// T3's program for Linux with its own page, from its maker's own release. It is downloaded on the computer that
// runs the rig and stays there: none of it goes into the repository, an image, an artifact or a cache of GitHub's.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const RELEASES = 'https://github.com/pingdotgg/t3code/releases';
/** What the rig takes of a release: the files of T3's own page, and T3's program, which looks for them next to it. */
export const PIECES = ['client', 't3'];

/** GitHub cuts a connection now and then, so everything is tried three times. */
async function patiently(work) {
  for (let tries = 3; ; tries--) {
    try {
      return await work();
    } catch (error) {
      if (tries === 1 || error.final) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

const get = async (url, options) => {
  const answer = await fetch(url, { headers: { 'user-agent': 'generic-client' }, ...options });
  if (answer.status >= 400) throw Object.assign(new Error(`${url} answered ${answer.status}.`), { final: answer.status === 404 });
  return answer;
};

/** The newest version of a kind: `latest` is the one T3 gives everybody, `nightly` the one it tries out. */
async function newest(kind) {
  if (kind === 'latest') {
    const to = await patiently(async () => (await get(`${RELEASES}/latest`, { redirect: 'manual' })).headers.get('location'));
    const found = /\/tag\/v([^/]+)$/.exec(to ?? '');
    if (found) return found[1];
  } else {
    // A page of the list has ten entries, and T3's builds for phones can fill more than one of them.
    for (let after = '', pages = 0; pages < 20; pages++) {
      const list = await patiently(async () => (await get(`${RELEASES}.atom${after}`)).text());
      const tags = [...list.matchAll(/\/releases\/tag\/([^"]+)"/g)].map(([, tag]) => tag);
      const found = tags.find((tag) => /^v[\w.]+-nightly\.[\w.]+$/.test(tag));
      if (found) return found.slice(1);
      if (!tags.length) break;
      after = `?after=${tags.at(-1)}`;
    }
  }
  throw new Error(`T3's list of releases names no ${kind} one.`);
}

/**
 * Downloads one version into `folder/<version>`, unless it is there, and returns the version.
 * `wanted` is `latest`, `nightly` or a version such as `0.1.17`.
 */
export async function fetchT3(wanted, folder) {
  const version = ['latest', 'nightly'].includes(wanted) ? await newest(wanted) : wanted.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+[\w.-]*$/.test(version)) throw new Error('Name a version such as 0.1.17, or latest or nightly.');
  const own = path.join(folder, version);
  if (PIECES.every((piece) => fs.existsSync(path.join(own, piece)))) return version;
  const from = `${RELEASES}/download/v${version}`;
  const name = `t3-${version}-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`;
  const sums = await patiently(async () => (await get(`${from}/SHA256SUMS`)).text());
  const sum = sums.split('\n').map((line) => line.trim().split(/\s+/)).find(([, file]) => file === name)?.[0];
  if (!sum) throw new Error(`T3 ${version} has no program for this kind of computer.`);
  fs.mkdirSync(folder, { recursive: true });
  // What a download left that was stopped halfway. One that still runs is younger.
  for (const name of fs.readdirSync(folder).filter((one) => one.startsWith('.fetch-'))) {
    const old = path.join(folder, name);
    if (Date.now() - (fs.statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 3_600_000) fs.rmSync(old, { recursive: true, force: true });
  }
  const half = fs.mkdtempSync(path.join(folder, '.fetch-'));
  try {
    const archive = path.join(half, name);
    await patiently(async () => {
      const hash = createHash('sha256');
      const read = new Transform({ transform(chunk, _encoding, done) { hash.update(chunk); done(null, chunk); } });
      await pipeline(Readable.fromWeb((await get(`${from}/${name}`)).body), read, fs.createWriteStream(archive));
      if (hash.digest('hex') !== sum) throw new Error(`${name} does not have the checksum its maker published.`);
    });
    await promisify(execFile)('tar', ['-xzf', archive, '-C', half]);
    const file = fs.readdirSync(half, { recursive: true, withFileTypes: true }).find((one) => one.name === 't3' && one.isFile());
    if (!file) throw new Error(`${name} holds no program named t3.`);
    fs.mkdirSync(own, { recursive: true });
    for (const piece of PIECES) {
      const [from, to] = [file.parentPath, own].map((dir) => path.join(dir, piece));
      if (fs.existsSync(to)) continue;
      if (fs.existsSync(from)) fs.renameSync(from, to);
      // This version came without a page of its own. The empty folder says so the next time.
      else fs.mkdirSync(to);
    }
  } finally {
    fs.rmSync(half, { recursive: true, force: true });
  }
  return version;
}
