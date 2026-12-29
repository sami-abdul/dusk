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
/** One line that hands on a package. The copied components use it. */
const OWN = 'web/src/lib/utils.ts';
/** What an author leaves in the work of others. */
const WORDS = /SPDX-License|\b(MIT|CC0|OFL|ISC|BSD|GPL|MPL)\b|Apache-2|Copyright (\(c\)|\d{4})|©|([Aa]dapted|[Cc]opied|[Pp]orted) from <?(https?:|[A-Z])/;
/** The outline of a drawing, such as a logo. */
const OUTLINE = /[Mm]\s*-?\.?\d[-\d.\s,a-zA-Z]{100,}/g;

/** The copied components, and what they import from this project, because that came along with them. */
function copiedAmong(files: string[]): Set<string> {
  const copied = new Set(files.filter((file) => COPIED.test(file)));
  for (const file of copied) {
    for (const [, name] of read(file).matchAll(/from ["']@\/([^"']+)["']/g)) {
      const at = files.find((one) => one === `web/src/${name}.ts` || one === `web/src/${name}.tsx`);
      if (at && at !== OWN) copied.add(at);
    }
  }
  return copied;
}

function mayBeByOthers(file: string): boolean {
  if (MEDIA.test(file)) return true;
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
  // What people do not get can have a page of its own beside it.
  const pages = ['NOTICES.md', ...files.filter((file) => file.endsWith('/NOTICES.md'))];
  const notices = pages.map(read).join('\n');
  const named = [...notices.matchAll(/^- (?:Files|Part of): (.+)$/gm)]
    .flatMap(([, names]) => [...names!.matchAll(/`([^`]+)`/g)].flatMap(([, name]) => writtenOut(name!)));
  const entries = notices.split(/^### /m).slice(1);
  const holds = (name: string, file: string) => (name.endsWith('/') ? file.startsWith(name) : file === name);

  // To mend it, add an entry with the source, the licence and, below, the text that the licence asks for.
  it('names every picture, font and sound, and every component and drawing by others', () => {
    const copied = copiedAmong(files);
    expect(files.filter((file) => (copied.has(file) || mayBeByOthers(file)) && !named.some((name) => holds(name, file)))).toEqual([]);
  });

  it('names nothing that is gone', () => {
    expect(named.filter((name) => !files.some((file) => holds(name, file)))).toEqual([]);
  });

  it('says of each piece where it is from, whose it is and which licence it has, and gives the text of that', () => {
    const titles = entries.map((entry) => entry.split('\n')[0]!);
    // The logos belong to their companies. The icons of the app and the picture of it are its own.
    const without = ['Logos of tools and plans', 'The app icons', 'The picture in the README'];
    const pieces = entries.filter((entry, i) => /^- (Files|Part of|Packages?): /m.test(entry) && !without.includes(titles[i]!));
    expect(pieces.length).toBeGreaterThan(0);
    for (const piece of pieces) {
      // What is in the public domain has no copyright line and asks for no text.
      if (!/^- Licence: CC0 1\.0 Universal$/m.test(piece)) expect(titles, piece).toContain(/^- Licence: (.+?)\. Copyright .+$/m.exec(piece)?.[1]);
      expect(piece).toMatch(/^- Source: <https:\/\/\S+>$/m);
    }
  });

  it('leaves the rest to the MIT License, which LICENSE holds word for word and every package of ours names', () => {
    const words = /^### MIT License\n[^]*?^```text\n([^]*?)^```$/m.exec(notices)![1];
    // The name of a product, in one or two words, and no person next to it as in "Dana Reyes and contributors".
    expect(/^MIT License\n\nCopyright \(c\) \d{4} [^\s,]+(?: [^\s,]+)? contributors\n\n([^]+)$/.exec(read('LICENSE'))?.[1]).toBe(words);
    // This one stands in for a package by others.
    const packages = files.filter((file) => /(^|\/)package\.json$/.test(file) && file !== 'scripts/t3-rig/machine/node-pty/package.json');
    expect(packages.length).toBeGreaterThan(3);
    expect(packages.filter((file) => JSON.parse(read(file)).license !== 'MIT')).toEqual([]);
    expect(read('voice/pyproject.toml')).toMatch(/^license = "MIT"$/m);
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
