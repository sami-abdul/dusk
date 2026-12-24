/**
 * Makes this Mac the one of a person who has used T3 Code for a while and was sent a file. T3 for Mac is open
 * with made-up threads. A page on this Mac offers the file, as a mail or a chat would.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hand, lookAtScreen } from '../lib/screen.mjs';
import { linkT3, openBothT3 } from '../lib/second-t3.mjs';
import { openT3 } from '../lib/t3-mac.mjs';
import { sleep } from '../lib/terminal.mjs';
import { click, open, t3OfThisMac } from './presses.mjs';

const { RUNNER_TEMP: temp, COMMIT, NEWER, T3, ORIGIN } = process.env;
const home = os.homedir();
const step = async (name, work) => {
  const from = Date.now();
  try {
    console.log(`${name}: ${(await work()) ?? 'done'} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
  } catch (err) {
    console.log(`${name} FAILED: ${err.message}`);
    fs.appendFileSync(path.join(temp, 'not-ready.txt'), `${name}: ${err.message}\n`);
  }
};
const node = fs.realpathSync(process.execPath);

await step('Icons', () => {
  // macOS 26 cannot draw its glass icons on GitHub's Intel Macs, and the service that tries ends with an error
  // each time. launchd then waits up to 20 minutes before it starts it again, and every program that wants an
  // icon stands still until then. Without that service they go on without the icon.
  const service = `gui/${process.getuid()}/com.apple.iconservices.iconservicesagent`;
  const { stdout } = spawnSync('launchctl', ['print', service], { encoding: 'utf8' });
  const crashes = Number(/successive crashes = (\d+)/.exec(stdout)?.[1] ?? 0);
  if (process.arch === 'arm64' && crashes === 0) return 'macOS draws them here';
  const { status, stderr } = spawnSync('launchctl', ['bootout', service], { encoding: 'utf8', timeout: 60_000 });
  return `its service ended with an error ${crashes} times, and ${status === 0 ? 'is off now' : `could not be switched off: ${stderr.trim()}`}`;
});
await step('A screen with room for two windows', () => {
  // An Intel Mac of GitHub's has 1920 x 1080 and nothing else. The other kind begins with 1024 x 768.
  if (process.arch === 'arm64') hand(temp, 'size', 1600, 900);
});
await step('New Terminal windows are zsh, as on a new Mac', () => {
  execFileSync('sudo', ['dscl', '.', '-create', `/Users/${os.userInfo().username}`, 'UserShell', '/bin/zsh']);
  // Folders and files of GitHub's that no person has.
  for (const name of ['.bash_profile', '.bashrc', '.zprofile', '.zshrc']) fs.rmSync(path.join(home, name), { force: true });
});
await step('No Node.js, as on a new Mac', () => {
  const gone = [];
  for (const folder of ['/usr/local/bin', '/opt/homebrew/bin']) {
    if (!fs.existsSync(folder)) continue;
    for (const name of ['node', 'npm', 'npx', 'corepack', 'yarn', 'pnpm']) {
      const file = path.join(folder, name);
      if (!fs.lstatSync(file, { throwIfNoEntry: false })) continue;
      execFileSync('sudo', ['rm', '-f', file]);
      gone.push(file);
    }
  }
  return gone.join(', ') || 'there was none';
});
await step('The file, and the page that offers it', () => {
  const files = path.join(temp, 'offered');
  fs.mkdirSync(path.join(files, 'newer'), { recursive: true });
  const repo = path.join(temp, 'offered.git');
  execFileSync('git', ['init', '-q', '--bare', repo]);
  const pack = (commit, file) => {
    execFileSync('git', ['-C', repo, 'fetch', '-q', '--depth=1', ORIGIN, commit], { stdio: 'pipe' });
    execFileSync('git', ['-C', repo, 'archive', '--format=tar.gz', '-o', file, 'FETCH_HEAD'], { stdio: 'pipe' });
  };
  pack(COMMIT, path.join(files, 'dusk.tar.gz'));
  if (NEWER) pack(NEWER, path.join(files, 'newer', 'dusk.tar.gz'));
  fs.writeFileSync(path.join(files, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Files for you</title><body style="font: 18px system-ui; margin: 60px"><h1>Files for you</h1><p><a href="dusk.tar.gz">dusk.tar.gz</a></p>${NEWER ? '<h2>Sent a week later</h2><p><a href="newer/dusk.tar.gz">The newer dusk.tar.gz</a></p>' : ''}`);
  spawn(node, [path.join(import.meta.dirname, 'page.mjs'), files], { detached: true, stdio: 'ignore' }).unref();
  return 'at http://localhost:8000';
});
if (T3 !== 'none') {
  const mine = ['one-ask', 'approval', 'failed-run', 'done', 'settled'];
  await step('T3 for Mac with made-up threads', async () => {
    if (T3 === 'two') {
      const { laptop, studio, words } = await openBothT3({ home, temp, out: temp });
      await linkT3(laptop, studio);
      for (const one of [laptop, studio]) await one.addAgent(node);
      await laptop.content(...mine);
      await studio.content('three-asks', 'failed-block', 'question');
      return words;
    }
    const { t3, version } = await openT3({ home, temp });
    await t3.addAgent(node);
    await t3.content(...mine, 'three-asks', 'question');
    return version;
  });
}
await step('The helper that reads the screen', () => {
  lookAtScreen(path.join(temp, 'first.jpg'), { temp });
});
if (T3 !== 'none') {
  await step('What T3 asks at its first start is answered', async () => {
    const answered = [];
    await open(path.basename(t3OfThisMac().app, '.app'), 30).catch((err) => answered.push(err.message));
    // It is over when there was nothing to answer twice, since a page can take a moment.
    for (let [i, nothing] = [0, 0]; i < 20 && nothing < 2; i++, await sleep(2500)) {
      const { text } = lookAtScreen(path.join(temp, 'first.jpg'), { temp });
      const next = /local networks/i.test(text) ? 'Allow' : ['Skip for now', 'Start'].find((word) => text.split('\n').some((line) => line.trim() === word));
      nothing = next ? 0 : nothing + 1;
      // macOS has the word in its question too, and in the button that says no. The last one says yes.
      if (next) answered.push(`${next} ${click(next, { last: next === 'Allow' && !/^Allow$/m.test(text) })}`);
      // The button at the end of its page can be further down.
      else hand(temp, 'scroll', 30);
    }
    return answered.join('\n') || 'it asked nothing';
  });
}
spawnSync('osascript', ['-e', 'tell application "Finder" to activate'], { timeout: 20_000 });
// The connections of this program to T3 would hold it.
process.exit(0);
