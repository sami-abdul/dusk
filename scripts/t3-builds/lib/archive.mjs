/** The archives: how one is packed, and how one is looked at without unpacking it. */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** The public directory's own tool takes no more than this. */
const MOST_BYTES = 128 * 1024 * 1024;
const MOST_UNPACKED = 512 * 1024 * 1024;
/** What each archive holds next to the interface. T3's own build writes the first one, with the text of every license. */
export const PAPERS = ['third-party-licenses.json', 'LICENSE-T3-CODE.txt', 'LICENSE-DUSK.txt', 'ABOUT-THIS-BUILD.txt'];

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
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const head = tar.subarray(at, at + 512);
    const kind = String.fromCharCode(head[156]);
    const full = [text(head.subarray(345, 500)), text(head.subarray(0, 100))].filter(Boolean).join('/');
    const size = parseInt(text(head.subarray(124, 136)), 8);
    if (!Number.isSafeInteger(size) || size < 0 || text(head.subarray(257, 262)) !== 'ustar') return 'it is no archive of the form we make';
    if (kind !== '0' && kind !== '5') return `${full} is neither a file nor a folder`;
    const name = full.replace(/^\.\//, '').replace(/\/$/, '');
    if (name.startsWith('/') || /[\\\0-\x1f:]/.test(name) || name.split('/').includes('..')) return `${JSON.stringify(full)} is no name for a file`;
    if (names.has(name.toLowerCase())) return `${name} is there twice`;
    if (/\.map$|(^|\/)\.env/.test(name)) return `${name} has no place in it`;
    if (kind === '0') names.add(name.toLowerCase());
    at += 512 + Math.ceil(size / 512) * 512;
  }
  const missing = ['index.html', ...PAPERS].find((name) => !names.has(name.toLowerCase()));
  return missing ? `${missing} is missing` : null;
}
