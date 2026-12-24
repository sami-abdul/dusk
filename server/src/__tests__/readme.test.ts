import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { T3_DOWNLOAD } from '@dusk/shared/types';
import { T3_PROFILE_MISMATCH } from '../config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const pages = ['README.md', 'PRODUCT.md', ...fs.readdirSync(path.join(root, 'docs')).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`)];

/** What GitHub calls each heading of a page in a link. */
const headings = (page: string) =>
  [...read(page).matchAll(/^#+ (.+)$/gm)].map(([, title]) => title!.toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s/g, '-'));

describe('The README and the pages behind it', () => {
  it('link only to files and headings that are there', () => {
    const broken = pages.flatMap((page) => [...read(page).matchAll(/\]\((?!https?:)([^)#\s]*)#?([^)\s]*)\)/g)]
      .filter(([, file, heading]) => {
        const target = file ? path.join(path.dirname(page), file) : page;
        return !fs.existsSync(path.join(root, target)) || (heading && !headings(target).includes(heading));
      })
      .map(([link]) => `${page}: ${link}`));
    expect(broken).toEqual([]);
  });

  it('have the words that the app sends a person to', () => {
    expect(read('README.md')).toContain(/"([^"]+)"/.exec(T3_PROFILE_MISMATCH)![1]);
  });

  it('send a person to the same page for T3 Code as setup does', () => {
    for (const page of ['README.md', 'docs/t3.md']) expect(read(page), page).toContain(T3_DOWNLOAD);
  });
});
