/** The ready builds of T3's interface: the list of them, the download, and unpacking one safely. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import zlib from 'node:zlib';
import { checkFiles } from './inside-t3-folder.mjs';
import { isModel } from './inside-t3-models.mjs';
import { megabytes } from './make.mjs';
import { APP, REPOSITORY } from './product.mjs';
import { run } from './shell.mjs';
import { Stop, stopped } from './talk.mjs';
import { readJson, writeWhole } from './versions.mjs';

/** Where they are. A test and a trial serve their own. */
const FROM = process.env.COMMAND_INBOX_T3_BUILDS || `${REPOSITORY}/releases/download/t3-interface`;
const LIST = 'builds.json';
/** Lies beside the interface and leads its entry to this app. */
export const COMPANION = 'companion.json';
const NAME = APP.toLowerCase();
const PREFIX = `${NAME}-for-t3-`;
/** An archive as it was fetched, or a part of one. */
const ARCHIVE = new RegExp(`^${PREFIX}\\d+\\.\\d+\\.\\d+(-[\\w.]+)?-\\d+\\.tar\\.gz(\\.part)?$`);
/** The listing for the public directory, for a computer that this app does not run on. */
export const LISTING = `${FROM}/${NAME}.json`;
/** An answer that brings nothing new for this long is dead. */
const SILENT_MS = 30_000;
/** While a new list takes the place of the one before, GitHub has none for some seconds. So it is asked again after each of these. A test waits less. */
const LIST_AGAIN_MS = (process.env.COMMAND_INBOX_T3_LIST_AGAIN_MS || '2000,4000,8000,15000').split(',').map(Number);
/** Far more than a build needs. What is larger is none. */
const MOST = { list: 5e6, packed: 200e6, unpacked: 1e9, files: 20_000 };
/** What a build needs on the disk for each byte of its archive, at most. */
const GROWS = 8;

export const isVersion = (word) => typeof word === 'string' && word.length < 80 && /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(word);

/** Ends the command with a reason that Settings knows: `none`, `unfit`, `offline`, `disk`, `late` or `bad`. */
export const stopFor = (why, line) => Object.assign(new Stop(line), { why });

const isBuild = (one) => isVersion(one?.t3) && Number.isSafeInteger(one.n) && one.n > 0 && one.file === `${PREFIX}${one.t3}-${one.n}.tar.gz`
  && /^[a-f0-9]{64}$/.test(one.sha256) && Number.isSafeInteger(one.bytes) && one.bytes > 0 && one.bytes <= MOST.packed;

/** Only what is written as agreed. The rest is left alone, also what a later format adds to a build. */
function readList(list) {
  if (list?.format !== 1 || !Array.isArray(list.builds)) return null;
  const unfit = Array.isArray(list.unfit) ? list.unfit.filter((one) => isVersion(one?.t3) && typeof one.why === 'string') : [];
  return { builds: list.builds.filter(isBuild), unfit };
}

/** The list as it was fetched last, or null. */
export const savedList = (p) => readList(readJson(path.join(p.archives, LIST)));

/** The newest build for exactly this version, or undefined. */
export const newestFor = (list, version) => list?.builds.filter((one) => one.t3 === version).sort((a, b) => b.n - a.n)[0];

const reasonOf = (err) => {
  const code = err.cause?.code ?? err.code;
  if (/ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/.test(code)) return 'This computer does not reach GitHub. Check the internet connection.';
  if (/CERT|SELF_SIGNED|ISSUER/.test(code)) return 'Something between this computer and GitHub shows a certificate that Node.js does not trust.';
  return `The download from GitHub broke off${code ? ` (${code})` : ''}.`;
};

/** Asks for one file and hands over its parts as they come. */
async function fetchFile(name, most, take) {
  const quiet = new AbortController();
  let clock;
  const alive = () => {
    clearTimeout(clock);
    clock = setTimeout(() => quiet.abort(Object.assign(new Error('silent'), { code: 'no answer' })), SILENT_MS);
  };
  try {
    alive();
    const answer = await fetch(`${FROM}/${name}`, { signal: AbortSignal.any([stopped, quiet.signal]), headers: { 'cache-control': 'no-cache' } });
    if (answer.status === 404) throw stopFor('none', `There are no ready builds of T3 Code's interface at ${FROM} now.`);
    if (!answer.ok) throw stopFor('offline', `GitHub does not hand it out now (${answer.status}).`);
    let had = 0;
    for await (const part of answer.body) {
      alive();
      had += part.length;
      if (had > most) throw stopFor('bad', `${name} is larger than it says. It was not used.`);
      take(part, had);
    }
    return had;
  } catch (err) {
    if (stopped.aborted) throw stopped.reason;
    if (err instanceof Stop || err.code === 'ENOSPC') throw err;
    throw stopFor('offline', reasonOf(quiet.signal.aborted ? quiet.signal.reason : err));
  } finally {
    clearTimeout(clock);
  }
}

/** The list as it is now. It is kept, so that a fetched build can go in place without the network. */
export async function fetchList(p) {
  const parts = [];
  for (const wait of [...LIST_AGAIN_MS, null]) {
    try {
      await fetchFile(LIST, MOST.list, (part) => parts.push(part));
      break;
    } catch (err) {
      if (err.why !== 'none' || wait === null) throw err;
    }
    await delay(wait, undefined, { signal: stopped }).catch(() => { throw stopped.reason; });
  }
  let list = null;
  try {
    list = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    // A page of some proxy, for example. The line below says so.
  }
  const read = readList(list);
  if (!read) throw stopFor('bad', list?.format > 1 ? `This ${APP} is too old for the list of builds. Update it first.` : 'GitHub sent something else than the list of builds.');
  writeWhole(path.join(p.archives, LIST), JSON.stringify(list));
  return read;
}

/** Why there is no build for a version, in the words of whoever tried to make it when there are some. */
export function noneFor(list, version) {
  const why = list.unfit.find((one) => one.t3 === version)?.why.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
  return why ? stopFor('unfit', `${APP} does not fit T3 Code ${version} yet: ${why}`) : stopFor('none', `There is no ready build for T3 Code ${version} yet.`);
}

const sumOf = (file) => {
  const sum = crypto.createHash('sha256');
  const open = fs.openSync(file, 'r');
  try {
    const part = Buffer.allocUnsafe(1 << 20);
    for (let count; (count = fs.readSync(open, part)) > 0;) sum.update(part.subarray(0, count));
  } finally {
    fs.closeSync(open);
  }
  return sum.digest('hex');
};

const archiveOf = (p, one) => path.join(p.archives, one.file);

/** Whether the archive is here, whole. */
export function isHere(p, one) {
  const file = archiveOf(p, one);
  return fs.statSync(file, { throwIfNoEntry: false })?.size === one.bytes && sumOf(file) === one.sha256;
}

/** Fetches an archive unless it is here. `tell` hears how far it is. */
export async function fetchBuild(p, one, tell) {
  if (isHere(p, one)) return;
  const { bavail, bsize } = fs.statfsSync(p.folder);
  const needed = one.bytes * GROWS;
  if (bavail * bsize < needed) throw stopFor('disk', `The disk is almost full: ${megabytes(bavail * bsize)} free, and this needs ${megabytes(needed)}.`);
  const part = `${archiveOf(p, one)}.part`;
  const open = fs.openSync(part, 'w');
  const sum = crypto.createHash('sha256');
  try {
    const had = await fetchFile(one.file, one.bytes, (bytes, done) => {
      fs.writeSync(open, bytes);
      sum.update(bytes);
      tell(done, one.bytes);
    });
    if (had !== one.bytes || sum.digest('hex') !== one.sha256) throw stopFor('bad', 'The download is not what the list of builds says. It was not used.');
    fs.fsyncSync(open);
    fs.closeSync(open);
    fs.renameSync(part, archiveOf(p, one));
  } catch (err) {
    try {
      fs.closeSync(open);
    } catch {
      // It was closed above.
    }
    fs.rmSync(part, { force: true });
    throw err;
  }
}

/** Removes every archive but the ones named, and the `others` that were fetched last. */
export function keepOnly(p, builds, others = 0) {
  const named = new Set(builds.filter(Boolean).map((one) => one.file));
  const rest = fs.readdirSync(p.archives).filter((name) => ARCHIVE.test(name) && !named.has(name))
    .map((name) => ({ name, at: name.endsWith('.part') ? 0 : fs.statSync(path.join(p.archives, name)).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const { name } of rest.filter(({ at }, index) => !at || index >= others)) fs.rmSync(path.join(p.archives, name), { force: true });
}

// ---- Unpacking ----

const BLOCK = 512;
const text = (bytes) => bytes.subarray(0, bytes.indexOf(0) < 0 ? bytes.length : bytes.indexOf(0)).toString('utf8');

/** The `path` of a pax header: lines of "length name=value". */
function paxPath(bytes) {
  for (let at = 0; at < bytes.length;) {
    const space = bytes.indexOf(0x20, at);
    const length = Number(bytes.subarray(at, space).toString());
    if (space < 0 || !Number.isSafeInteger(length) || length <= space - at + 1) break;
    const line = bytes.subarray(space + 1, at + length - 1).toString('utf8');
    if (line.startsWith('path=')) return line.slice(5);
    at += length;
  }
  return null;
}

/** The files of an archive, each with its name and its bytes. Anything but plain files and folders ends it. */
export function* filesOf(archive) {
  const bad = (why) => stopFor('bad', `The archive holds ${why}. It was not used.`);
  let bytes;
  try {
    bytes = zlib.gunzipSync(archive, { maxOutputLength: MOST.unpacked });
  } catch {
    throw stopFor('bad', 'The archive cannot be unpacked. It was not used.');
  }
  let long = null;
  let count = 0;
  for (let at = 0; at + BLOCK <= bytes.length;) {
    const head = bytes.subarray(at, at + BLOCK);
    if (head.every((byte) => byte === 0)) return;
    const sum = head.reduce((all, byte, index) => all + (index >= 148 && index < 156 ? 0x20 : byte), 0);
    if (parseInt(text(head.subarray(148, 156)), 8) !== sum) throw bad('a damaged entry');
    const size = Number.parseInt(text(head.subarray(124, 136)).trim() || '0', 8);
    const body = bytes.subarray(at + BLOCK, at + BLOCK + size);
    if (!(size >= 0) || body.length !== size) throw bad('a file that is cut off');
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    const kind = String.fromCharCode(head[156] || 0x30);
    if (kind === 'g') continue;
    if (kind === 'x') {
      long = paxPath(body) ?? long;
      continue;
    }
    if (kind === 'L') {
      long = text(body);
      continue;
    }
    const before = text(head.subarray(257, 263)) === 'ustar' ? text(head.subarray(345, 500)) : '';
    const name = (long ?? [before, text(head.subarray(0, 100))].filter(Boolean).join('/')).replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    long = null;
    if (kind !== '0' && kind !== '5') throw bad(`something that is no plain file or folder: ${JSON.stringify(name.slice(0, 80))}`);
    if (kind === '5' && ['', '.'].includes(name)) continue;
    if (/[\u0000-\u001f\\]/.test(name) || name.split('/').some((part) => ['', '.', '..'].includes(part))) throw bad(`a path that leads outside: ${JSON.stringify(name.slice(0, 80))}`);
    if (++count > MOST.files) throw bad('too many files');
    if (kind === '0') yield { name, body };
  }
  throw bad('no end');
}

// ---- A build that is ready to go in place ----

/** What `interface.new` holds: for which build, the size of each file, and whether all of it reached the disk. */
const preparedIn = (p) => readJson(p.prepared) ?? {};

/** Stops when a file of someone else is where builds are fetched and unpacked. */
export function checkFetched(p) {
  checkFiles(p.archives, (name) => ARCHIVE.test(name) || [LIST, `${LIST}.new`].includes(name));
  const { files = {} } = preparedIn(p);
  checkFiles(p.unpacked, (name) => Object.hasOwn(files, name) || name === COMPANION);
}

/** The build that waits unpacked, or null. */
export function waiting(p) {
  const { t3, n, whole } = preparedIn(p);
  return whole && fs.existsSync(p.unpacked) ? { version: t3, n } : null;
}

/** Whether exactly this build waits unpacked, with every file. */
export function isPrepared(p, one) {
  const { sha256, whole, files } = preparedIn(p);
  return Boolean(whole) && sha256 === one.sha256 && Object.entries(files).every(([name, size]) => {
    const file = fs.lstatSync(path.join(p.unpacked, name), { throwIfNoEntry: false });
    return file?.isFile() && file.size === size;
  });
}

/**
 * Unpacks an archive that was checked into a folder of its own, and waits until the disk has it. That can take a
 * minute on a busy computer, so it is done long before T3 needs the build. Nothing of an earlier try is in it.
 */
export async function prepare(p, one) {
  if (isPrepared(p, one)) return;
  checkFetched(p);
  const files = [...filesOf(fs.readFileSync(archiveOf(p, one)))];
  if (!files.some(({ name }) => name === 'index.html')) throw stopFor('bad', 'The archive holds no index.html. It was not used.');
  // Where the entry leads is for this computer to say, and nobody may hand on the 3D models. The release takes neither.
  const other = files.find(({ name }) => name.toLowerCase() === COMPANION || isModel(name));
  if (other) throw stopFor('bad', `The archive holds ${other.name}, which has no place in it. It was not used.`);
  const about = { t3: one.t3, n: one.n, sha256: one.sha256, files: Object.fromEntries(files.map(({ name, body }) => [name, body.length])) };
  fs.rmSync(p.unpacked, { recursive: true, force: true });
  // The names first, so that a run that was cut off leaves no file that nobody knows.
  writeWhole(p.prepared, JSON.stringify(about));
  try {
    fs.mkdirSync(p.unpacked);
    for (const { name, body } of files) {
      const file = path.join(p.unpacked, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // Never over a file that is there: two names can be one where the disk does not tell large letters from small ones.
      fs.writeFileSync(file, body, { flag: 'wx' });
    }
  } catch (err) {
    fs.rmSync(p.unpacked, { recursive: true, force: true });
    throw err;
  }
  await toDisk();
  writeWhole(p.prepared, JSON.stringify({ ...about, whole: true }));
}

/** Waits until all that was written is on the disk. A power cut after a change of builds must not find files that never got there. */
export async function toDisk() {
  await run('sync', []).catch(() => {});
  stopped.throwIfAborted();
}
