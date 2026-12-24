import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Names the product has had. Add a new one after a rename, unless it is a common word. They are
 * spelled out here, because taking them from `BRAND` would make a rename fail this test.
 */
const PRODUCT_NAME = /\b(?:Command Inbox|Dusk)\b/;

const repo = new URL('../../../../', import.meta.url);

/** Every piece of text the program can show or send. Comments and identifiers are not text. */
function textsIn(file: string, source: string): string[] {
  const texts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node)) {
      texts.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false));
  return texts;
}

function sourcesOf(folder: string): string[] {
  return readdirSync(new URL(folder, repo), { recursive: true, encoding: 'utf8' })
    .map((file) => `${folder}${file.replaceAll('\\', '/')}`)
    .filter((file) => /\.tsx?$/.test(file) && !/\/(?:__tests__|liquid-glass)\//.test(file));
}

describe('the product name', () => {
  it('is read from the brand module everywhere else', () => {
    const files = [...sourcesOf('web/src/'), ...sourcesOf('web/vite/'), ...sourcesOf('server/src/'), ...sourcesOf('packages/shared/src/')];
    expect(files.length).toBeGreaterThan(100);
    const written = files.flatMap((file) => {
      const source = readFileSync(new URL(file, repo), 'utf8');
      if (!PRODUCT_NAME.test(source)) return []; // Parsing is slow, and few files mention a name at all.
      return textsIn(file, source)
        .filter((text) => PRODUCT_NAME.test(text))
        .map((text) => `${file}: ${text.trim().slice(0, 80)}`);
    });
    expect(written.filter((line) => !line.startsWith('packages/shared/src/brand.ts: '))).toEqual([]);
  });

  it('is a placeholder in the files a browser loads before React', () => {
    for (const file of ['web/index.html', 'web/shell/sw.js', 'web/shell/away.html']) {
      const source = readFileSync(new URL(file, repo), 'utf8');
      expect(source, file).not.toMatch(PRODUCT_NAME);
      expect(source, file).toMatch(/BRAND_NAME/);
    }
  });

  it('would be noticed in plain text, a template and JSX, and not in a comment', () => {
    const source = "// Dusk\nconst a = 'Dusk'; const b = `Open Dusk ${a}`; const c = <p>Dusk</p>; import { DuskLogo } from './DuskLogo';";
    expect(textsIn('sample.tsx', source).filter((text) => PRODUCT_NAME.test(text))).toEqual(['Dusk', 'Open Dusk ', 'Dusk']);
  });
});
