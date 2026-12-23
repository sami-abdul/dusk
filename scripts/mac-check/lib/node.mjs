/** Node.js the ways people get it on a Mac: the installer on its site, Homebrew and nvm. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { check } from './report.mjs';

const text = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
};

/** What the download page offers first: the newest long-term release, as a package for the Mac. */
export async function installNodeFromItsSite(temp) {
  const releases = JSON.parse(await text('https://nodejs.org/dist/index.json'));
  const release = releases.find((entry) => entry.lts && entry.files.includes('osx-x64-pkg'));
  const name = `node-${release.version}.pkg`;
  const from = `https://nodejs.org/dist/${release.version}`;
  const bytes = Buffer.from(await (await fetch(`${from}/${name}`)).arrayBuffer());
  const sums = await text(`${from}/SHASUMS256.txt`);
  const sum = createHash('sha256').update(bytes).digest('hex');
  check(sums.includes(`${sum}  ${name}`), `${name} does not have the checksum its maker published.`);
  const file = path.join(temp, name);
  fs.writeFileSync(file, bytes);
  execFileSync('sudo', ['installer', '-pkg', file, '-target', '/'], { stdio: 'pipe' });
  return `${release.version}, in ${execFileSync('/bin/zsh', ['-c', 'ls -l /usr/local/bin/node'], { encoding: 'utf8' }).trim()}`;
}

/** Homebrew's folder: another one on Apple silicon than on Intel. */
export const BREW = process.arch === 'arm64' ? '/opt/homebrew' : '/usr/local';
/** The line Homebrew asks people to add to their profile, so new windows find what it installs. */
export const BREW_PROFILE = `eval "$(${BREW}/bin/brew shellenv)"`;
export const NVM_VERSION = 'v0.42.0';
