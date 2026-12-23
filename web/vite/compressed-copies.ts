import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Plugin } from 'vite';

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

/** Fonts and images are compressed already. */
const TEXT = /\.(?:css|html|js|json|svg)$/;
/** A smaller file fits one network packet either way. */
const LEAST_BYTES = 1_400;

/** Writes `<file>.br` and `<file>.gz` beside each text file the build made. */
export async function writeCompressedCopies(dir: string, files: string[]): Promise<void> {
  await Promise.all(files.filter((file) => TEXT.test(file)).map(async (file) => {
    const target = path.join(dir, file);
    const body = await readFile(target);
    if (body.length < LEAST_BYTES) return;
    // The highest level takes twice as long to save another hundredth.
    const params = { [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_SIZE_HINT]: body.length };
    await Promise.all([
      brotli(body, { params }).then((packed) => writeFile(`${target}.br`, packed)),
      gz(body, { level: 9 }).then((packed) => writeFile(`${target}.gz`, packed)),
    ]);
  }));
}

/**
 * The server sends these copies to a browser that can read them, so a phone loads less than a third
 * of the bytes and nothing is compressed while it waits.
 */
export function compressedCopies(): Plugin {
  return {
    name: 'compressed-copies',
    apply: 'build',
    writeBundle: { order: 'post', handler: ({ dir }, bundle) => writeCompressedCopies(dir!, Object.keys(bundle)) },
  };
}
