import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND, renderAppIconSvg } from '@dusk/shared/brand';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* What goes into T3's interface, and what happens where it does not fit. T3's real source is tried apart from this. */

const REPO = path.resolve(import.meta.dirname, '../../..');
const { CHANGED, fingerprint, NEW_FILES, OWN, PIECES, putIn, wordsFor } = await import(path.join(REPO, 'scripts/lib/inside-t3-pieces.mjs'));
interface Piece { file: string; at: string; extra?: boolean }
const pieces: Piece[] = PIECES;
const WORDS = wordsFor({ version: '0.1.18', commit: 'c0ffee' });

let dir = '';
const at = (file: string) => path.join(dir, file);
const read = (file: string) => fs.readFileSync(at(file), 'utf8');
/** A made-up T3 that has every place once, with lines of its own around it. */
const setUp = () => {
  for (const file of CHANGED) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), `first line\n${pieces.filter((one) => one.file === file).map((one) => `${one.at}\nT3 line\n`).join('')}`);
  }
};
/** Every file with its content, to see that nothing changed. */
const all = () => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
  .map((one) => path.join(one.parentPath, one.name)).sort().map((file) => [file, fs.readFileSync(file, 'base64')]);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inside-t3-'));
  setUp();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('What goes into T3\'s interface', () => {
  it('puts in the entry, the name and the files, and leaves no word open', () => {
    expect(putIn(dir, WORDS)).toBeNull();
    const text = [...CHANGED, ...Object.values<string>(NEW_FILES)].filter((file) => /\.(tsx?|html)$/.test(file)).map(read).join('\n');
    expect(text).not.toMatch(/@[A-Z]+@/);
    expect(read('apps/web/src/components/sidebar/SidebarChrome.tsx')).toContain('<CompanionEntry item={SidebarUtilityItem}');
    expect(read('apps/web/src/components/companion-link.ts')).toContain(`COMPANION = "${BRAND.name}"`);
    expect(read('apps/web/src/components/companion-link.ts')).toContain(`PARTS = "${fingerprint()}"`);
    expect(read('apps/web/src/components/companion.tsx')).toContain('t3code/tree/c0ffee');
    expect(read('apps/web/src/components/CommandPalette.tsx')).toContain(`title: "Open ${BRAND.name}"`);
    expect(read('apps/web/index.html')).not.toContain('T3 Code');
    expect(JSON.parse(read('apps/web/public/manifest.webmanifest'))).toMatchObject({ name: BRAND.name, description: expect.stringContaining('unofficial') });
  });

  it('names every file that it writes as its own', () => {
    const before = new Map(all().map(([file, content]) => [file, content]));
    putIn(dir, WORDS);
    const written = all().filter(([file, content]) => before.get(file) !== content).map(([file]) => path.relative(dir, file));
    expect(written.filter((file) => !OWN.includes(file))).toEqual([]);
  });

  /** T3's device view, with one of its models. */
  const withModels = (text = 'import {\n  resolveDeviceModelId,\n} from "x";\nimport duo from "./models/iphone-duo.glb?url";\nexport const deviceModel = (platform, name) => resolveDeviceModelId(platform, name) && { url: duo };\n') => {
    const folder = 'apps/web/src/components/device/';
    fs.mkdirSync(at(`${folder}models`), { recursive: true });
    fs.writeFileSync(at(`${folder}deviceModels.ts`), text);
    for (const name of ['iphone-duo.glb', 'sources.json']) fs.writeFileSync(at(`${folder}models/${name}`), name);
    return `${folder}deviceModels.ts`;
  };

  it('takes out the 3D models that nobody may hand on, and T3 then finds none for any device', () => {
    const file = withModels();
    expect(putIn(dir, WORDS)).toBeNull();
    expect(fs.readdirSync(path.dirname(at(`${file.replace('deviceModels.ts', 'models/x')}`)))).toEqual(['sources.json']);
    expect(read(file)).not.toMatch(/\.glb|resolveDeviceModelId\(/);
    expect(read(file)).toContain('=> noModel() && { url: duo }');
    expect(OWN).toContain(file);
  });

  it('changes nothing when T3 has a model where they cannot be taken out', () => {
    const file = withModels('export const models = import.meta.glob("./models/*.glb");\n');
    const before = all();
    expect(putIn(dir, WORDS)).toBe(`${file} no longer has the place where the 3D models are left out`);
    expect(all()).toEqual(before);
    withModels();
    fs.writeFileSync(at('apps/web/public/watch.usdz'), 'x');
    expect(putIn(dir, WORDS)).toBe('T3 Code has a 3D model at apps/web/public/watch.usdz now');
  });

  it('changes nothing and says in one line which place is gone, or there twice', () => {
    for (const { file, at: place } of pieces.filter((one) => !one.extra)) {
      for (const other of ['moved', place + place]) {
        setUp();
        fs.writeFileSync(at(file), read(file).replace(place, () => other));
        const before = all();
        expect(putIn(dir, WORDS)).toMatch(new RegExp(`^${file.replace(/[.$]/g, '\\$&')} no longer has the place where .+ goes$`));
        expect(all()).toEqual(before);
      }
    }
  });

  it('changes nothing when a file of T3 is gone, or one has the name of ours', () => {
    for (const file of CHANGED.filter((one: string) => !/CommandPalette\.tsx|t3WordmarkPath\.ts|shareCard\.ts/.test(one))) {
      setUp();
      fs.rmSync(at(file));
      const before = all();
      expect(putIn(dir, WORDS)).toBe(`${file} is gone`);
      expect(all()).toEqual(before);
    }
    setUp();
    fs.writeFileSync(at('apps/web/src/components/companion.tsx'), 'theirs');
    expect(putIn(dir, WORDS)).toContain('of its own now');
    expect(read('apps/web/src/components/companion.tsx')).toBe('theirs');
  });

  it('changes nothing when T3 shows its logo in one more place', () => {
    for (const text of ['<path d="M33.4509 93V47.56H15" />', 'import icon from "../../../../assets/prod/icon.png";']) {
      fs.writeFileSync(at('apps/web/src/components/Other.tsx'), text);
      const before = all();
      expect(putIn(dir, WORDS)).toBe('T3\'s logo stands in apps/web/src/components/Other.tsx now');
      expect(all()).toEqual(before);
    }
  });

  it('goes without the command palette when only that has changed', () => {
    const palette = 'apps/web/src/components/CommandPalette.tsx';
    fs.writeFileSync(at(palette), 'something else');
    expect(putIn(dir, WORDS)).toBeNull();
    expect(read(palette)).toBe('something else');
    expect(read('apps/web/src/components/wrapped/shareCard.ts')).toContain(`"${BRAND.name}"`);
    fs.rmSync(dir, { recursive: true });
    setUp();
    fs.rmSync(at(palette));
    expect(putIn(dir, WORDS)).toBeNull();
  });

  it('has one fingerprint for all versions of T3', () => {
    expect(fingerprint()).toMatch(/^[0-9a-f]{64}$/);
    expect(wordsFor({ version: '0.1.19', commit: 'other' }).PARTS).toBe(WORDS.PARTS);
  });

  it('has icons that are drawn from the logo of today', () => {
    for (const size of [16, 32, 48, 180]) {
      const png = fs.readFileSync(path.join(REPO, `scripts/inside-t3/icons/${size}.png`));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
      expect(png.toString('latin1'), `icon of ${size}, run "pnpm icons"`).toContain(crypto.createHash('sha256').update(renderAppIconSvg(size)).digest('hex'));
    }
    putIn(dir, WORDS);
    expect(read('apps/web/src/components/t3WordmarkPath.ts')).toContain('"M34.73 65A28 28 0 1 1 90.73 65A28 28 0 1 1 34.73 65ZM59.44 65A11.53 11.53 0 1 0 82.5 65A11.53 11.53 0 1 0 59.44 65Z"');
    const ico = fs.readFileSync(at('apps/web/public/favicon.ico'));
    expect([...ico.subarray(0, 8)]).toEqual([0, 0, 1, 0, 1, 0, 48, 48]);
    expect(ico.subarray(ico.readUInt32LE(18)).length).toBe(ico.readUInt32LE(14));
  });

  it('is read by the command without a build of the shared package', () => {
    const { status, stderr } = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', '-e', `import(${JSON.stringify(path.join(REPO, 'scripts/lib/inside-t3-pieces.mjs'))})`,
    ], { encoding: 'utf8' });
    expect([status, stderr]).toEqual([0, '']);
  });
});
