import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');

it('numbers no value in a statement, because Node before 24.7 refuses ?1', () => {
  const files = ['server/src', 'scripts'].flatMap((folder) => (fs.readdirSync(path.join(root, folder), { recursive: true }) as string[])
    .filter((name) => /\.(ts|mjs)$/.test(name) && !/\.test\.|__tests__/.test(name)).map((name) => path.join(folder, name)));
  expect(files).toContain(path.join('server/src', 'db.ts'));
  expect(files.filter((file) => /[\s(,=<>|+*/%-]\?\d/.test(fs.readFileSync(path.join(root, file), 'utf8')))).toEqual([]);
});
