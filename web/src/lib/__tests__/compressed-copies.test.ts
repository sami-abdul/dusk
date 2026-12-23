import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { writeCompressedCopies } from '../../../vite/compressed-copies';

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'copies-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('writes copies of long text files that unpack to the file, and leaves the rest alone', async () => {
  const script = 'export const text = "long";\n'.repeat(200);
  writeFileSync(path.join(dir, 'index.js'), script);
  writeFileSync(path.join(dir, 'small.js'), 'export {};\n');
  writeFileSync(path.join(dir, 'icon.png'), Buffer.alloc(5000));
  await writeCompressedCopies(dir, ['index.js', 'small.js', 'icon.png']);
  expect(readdirSync(dir).sort()).toEqual(['icon.png', 'index.js', 'index.js.br', 'index.js.gz', 'small.js']);
  expect(brotliDecompressSync(readFileSync(path.join(dir, 'index.js.br'))).toString()).toBe(script);
  expect(gunzipSync(readFileSync(path.join(dir, 'index.js.gz'))).toString()).toBe(script);
});
