import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);
const src = new URL('src/', root);
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
  .map((file) => ({ file: file.replaceAll('\\', '/'), text: readFileSync(new URL(file, src), 'utf8') }));

describe('package layout', () => {
  it('loads Zod only behind the schemas entry point', () => {
    const withZod = sources.filter(({ text }) => /from 'zod'/.test(text)).map(({ file }) => file).sort();
    expect(withZod).toEqual([
      'contracts/access.schema.ts', 'contracts/asks.schema.ts', 'contracts/comms.schema.ts', 'contracts/contexts.schema.ts',
      'contracts/environments.schema.ts', 'contracts/flow.schema.ts', 'contracts/found-workstreams.schema.ts', 'contracts/inside-t3.schema.ts', 'contracts/maintenance.schema.ts', 'contracts/needed.schema.ts',
      'contracts/onboarding.schema.ts', 'contracts/page-alerts.schema.ts', 'contracts/workstreams.schema.ts', 'schemas.ts',
    ]);
    const importsSchemas = sources.filter(({ file, text }) => /schemas?\.js'/.test(text) && !/schemas?\.ts$/.test(file));
    expect(importsSchemas.map(({ file }) => file)).toEqual([]);
  });

  it('uses nothing that only Node or only a browser has', () => {
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/from 'node:|\bprocess\.|\bwindow\.|\bdocument\.|\blocalStorage\b/);
    }
  });

  it('exports every top-level module', () => {
    const { exports } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as {
      exports: Record<string, { types: string; default: string }>;
    };
    const expected = sources.filter(({ file }) => !file.includes('/')).map(({ file }) => file.replace('.ts', ''));
    const entries = Object.entries(exports).map(([path, target]) => {
      const name = path === '.' ? 'index' : path.slice(2);
      expect(target).toEqual({ types: `./dist/${name}.d.ts`, default: `./dist/${name}.js` });
      return name;
    });
    expect(entries.sort()).toEqual(expected.sort());
  });
});
