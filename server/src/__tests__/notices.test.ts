import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../../..');
const isCheckout = fs.existsSync(path.join(REPO, '.git'));
const read = (file: string) => fs.readFileSync(path.join(REPO, file), 'utf8');

const MEDIA = /\.(png|jpe?g|gif|webp|avif|bmp|ico|icns|svg|woff2?|ttf|otf|eot|mp3|wav|ogg|oga|opus|m4a|aac|flac|mp4|webm|mov|pdf|riv)$/i;
const CODE = /\.(tsx?|[cm]?js|css|html|sh|py)$/;
/** Where the components of others are copied to. */
const COPIED = /^web\/src\/components\/(ui|liquid-glass)\//;
/** What an author leaves in the work of others. */
const WORDS = /SPDX-License|\b(MIT|CC0|OFL|ISC|BSD|GPL|MPL)\b|Apache-2|Copyright (\(c\)|\d{4})|©|([Aa]dapted|[Cc]opied|[Pp]orted) from <?(https?:|[A-Z])/;
/** The outline of a drawing, such as a logo. */
const OUTLINE = /[Mm]\s*-?\.?\d[-\d.\s,a-zA-Z]{100,}/g;

function mayBeByOthers(file: string): boolean {
  if (MEDIA.test(file) || COPIED.test(file)) return true;
  if (!CODE.test(file) || file.includes('__tests__')) return false;
  const text = read(file);
  return WORDS.test(text) || (text.match(OUTLINE) ?? []).some((line) => line.replace(/\D/g, '').length > 40);
}

/** `a/{b,c}.ts` as `a/b.ts` and `a/c.ts`. */
function writtenOut(name: string): string[] {
  const [, before, choices, after] = /^(.*)\{(.+)\}(.*)$/.exec(name) ?? [];
  return choices === undefined ? [name] : choices.split(',').map((choice) => before + choice + after);
}

describe.skipIf(!isCheckout)('NOTICES.md', () => {
  const files = isCheckout ? execFileSync('git', ['-C', REPO, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean) : [];
  const notices = read('NOTICES.md');
  const named = [...notices.matchAll(/^- (?:Files|Part of): (.+)$/gm)]
    .flatMap(([, names]) => [...names!.matchAll(/`([^`]+)`/g)].flatMap(([, name]) => writtenOut(name!)));
  const entries = notices.split(/^### /m).slice(1);
  const holds = (name: string, file: string) => (name.endsWith('/') ? file.startsWith(name) : file === name);

  // To mend it, add an entry with the source, the licence and, below, the text that the licence asks for.
  it('names every picture, font and sound, and every component and drawing by others', () => {
    expect(files.filter((file) => mayBeByOthers(file) && !named.some((name) => holds(name, file)))).toEqual([]);
  });

  it('names nothing that is gone', () => {
    expect(named.filter((name) => !files.some((file) => holds(name, file)))).toEqual([]);
  });

  it('gives each licence it names with its text, and each piece with its source', () => {
    const titles = entries.map((entry) => entry.split('\n')[0]);
    for (const entry of entries) {
      for (const [, licence] of entry.matchAll(/^- Licence: (.+?)(?:\. Copyright .*)?$/gm)) {
        expect(titles).toContain(licence);
        expect(entry).toMatch(/^- Source: <https:\/\/\S+>$/m);
      }
    }
  });

  it('gives the copyright of a fetched package in the words of the one that is installed', () => {
    const fetched = entries.filter((entry) => /^- Packages?: /m.test(entry));
    expect(fetched.length).toBeGreaterThan(0);
    for (const entry of fetched) {
      const copyright = /^- Licence: .+?\. (Copyright .+)$/m.exec(entry)?.[1];
      for (const [, name] of /^- Packages?: (.+)$/m.exec(entry)![1]!.matchAll(/`([^`]+)`/g)) {
        expect(read(`web/node_modules/${name}/LICENSE`)).toContain(copyright);
      }
    }
  });
});
