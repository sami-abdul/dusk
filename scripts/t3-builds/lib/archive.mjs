/** The archives: how one is packed, and how one is looked at without unpacking it. */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { isModel } from '../../lib/inside-t3-models.mjs';
import { SLUG } from './rules.mjs';

/** The public directory's own tool takes no more than this. */
const MOST_BYTES = 128 * 1024 * 1024;
const MOST_UNPACKED = 512 * 1024 * 1024;
export const OUR_LICENSE = `LICENSE-${SLUG.toUpperCase()}.txt`;
/** What each archive holds next to the interface. T3's own build writes the first one, with the text of every license. */
export const PAPERS = ['third-party-licenses.json', 'LICENSE-T3-CODE.txt', 'LICENSE-GNU-3.0.txt', OUR_LICENSE, 'ABOUT-THIS-BUILD.txt'];

export const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const filesIn = (folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => !one.isDirectory()).map((one) => path.join(one.parentPath, one.name));

/** Packs a folder. The same files give the same archive, whoever packs them and when. */
export function pack(folder, file, seconds) {
  const tar = execFileSync('tar', ['--sort=name', '--format=ustar', '--owner=0', '--group=0', '--numeric-owner', '--mode=u=rwX,go=rX', `--mtime=@${seconds}`, '-cf', '-', '-C', folder, '.'], { maxBuffer: MOST_UNPACKED });
  fs.writeFileSync(file, zlib.gzipSync(tar, { level: 9 }));
}

/** The files of a folder that name one of these folders of the machine. */
export const naming = (folder, places) => filesIn(folder).filter((file) => {
  const bytes = fs.readFileSync(file);
  return places.some((place) => bytes.includes(place));
}).map((file) => path.relative(folder, file));

/** What stands in a header as its sum: all its bytes, with blanks in the place of the sum. A reader skips a header where it is wrong. */
const sumOf = (head) => head.reduce((sum, byte, at) => sum + (at >= 148 && at < 156 ? 32 : byte), 0);
const isEmpty = (bytes) => bytes.every((byte) => byte === 0);
const number = (bytes) => (/^ *[0-7]+[ \0]*$/.test(bytes.toString('latin1')) ? parseInt(bytes.toString('latin1'), 8) : NaN);
const text = (bytes) => bytes.toString('utf8').replace(/\0[\s\S]*$/, '');

/** Why an archive may not be published, or null. It reads the names in it and unpacks nothing to the disk. */
export function problemOf(packed) {
  if (packed.length > MOST_BYTES) return `it has ${packed.length} bytes`;
  let tar;
  try {
    tar = zlib.gunzipSync(packed, { maxOutputLength: MOST_UNPACKED });
  } catch {
    return 'it cannot be unpacked';
  }
  const names = new Set();
  const isOver = (at) => at + 512 > tar.length || isEmpty(tar.subarray(at, at + 512));
  let at = 0;
  while (!isOver(at)) {
    const head = tar.subarray(at, at + 512);
    const kind = String.fromCharCode(head[156]);
    const full = [text(head.subarray(345, 500)), text(head.subarray(0, 100))].filter(Boolean).join('/');
    const size = number(head.subarray(124, 136));
    if (head.toString('latin1', 257, 265) !== 'ustar\x0000' || number(head.subarray(148, 156)) !== sumOf(head) || head[0] === 0
      || !Number.isSafeInteger(size) || (kind === '5' && size > 0) || at + 512 + size > tar.length) return 'it is no archive of the form we make';
    if (kind !== '0' && kind !== '5') return `${full} is neither a file nor a folder`;
    const name = full.replace(/^\.\//, '').replace(/\/$/, '');
    if (name.startsWith('/') || /[\\\0-\x1f:]/.test(name) || name.split('/').includes('..')) return `${JSON.stringify(full)} is no name for a file`;
    if (names.has(name.toLowerCase())) return `${name} is there twice`;
    // `companion.json` would tell the entry which address to open. Only the setup on a person's own computer writes it.
    if (/\.map$|(^|\/)\.env|^companion\.json$/i.test(name) || isModel(name)) return `${name} has no place in it`;
    if (kind === '0') names.add(name.toLowerCase());
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (at >= tar.length || !isEmpty(tar.subarray(at))) return 'it does not end as an archive does';
  const missing = ['index.html', ...PAPERS].find((name) => !names.has(name.toLowerCase()));
  return missing ? `${missing} is missing` : null;
}
