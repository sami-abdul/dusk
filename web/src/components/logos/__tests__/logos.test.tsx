import fs from 'node:fs';
import path from 'node:path';
import { TOOL_IDS } from '@dusk/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProviderLogo } from '../../ProviderLogo';
import { PlanLogo, ToolLogo } from '../Logo';
import { MARKS, planLogo, toolLogo } from '../marks';

const folder = path.join(import.meta.dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(folder, file), 'utf8');
const files = fs.readdirSync(path.join(folder, 'files'));
/** Each file by the address it is drawn from. */
const addresses = new Map(
  Object.entries(import.meta.glob<string>('../files/*.svg', { eager: true, import: 'default' })).map(([file, address]) => [address, path.basename(file)])
);
/** The files a drawn logo points at. */
const drawn = (markup: string) =>
  [...markup.matchAll(/<img src="([^"]+)"/g)].map((m) => addresses.get(m[1].replaceAll('&#x27;', "'").replaceAll('&amp;', '&')));

/** The plans T3 can run today, by T3's own names, and the names older installs keep. */
const T3_PLANS = ['claudeAgent', 'codex', 'cursor', 'opencode', 'antigravity', 'fx', 'kiro', 'muse', 'pi'];
const OLDER_PLANS = ['claude', 'openai', 'gemini', 'grok'];

describe('logos', () => {
  it.each(TOOL_IDS)('draws %s with its own logo, large and small, never with letters', (id) => {
    for (const size of [32, 18]) {
      const markup = renderToStaticMarkup(<ToolLogo id={id} name="Acme Tool" size={size} />);
      expect(drawn(markup)).not.toHaveLength(0);
      for (const file of drawn(markup)) expect(files).toContain(file);
      expect(markup.replace(/<[^>]+>/g, '')).toBe('');
    }
  });

  it.each([...T3_PLANS, ...OLDER_PLANS])('draws the plan %s with its own logo, never with letters', (driver) => {
    const markup = renderToStaticMarkup(<><PlanLogo driver={driver} name="Acme Plan" /><ProviderLogo driver={driver} fallbackText="AP" /></>);
    expect(drawn(markup)).not.toHaveLength(0);
    for (const file of drawn(markup)) expect(files).toContain(file);
    expect(markup.replace(/<[^>]+>/g, '')).toBe('');
  });

  it('knows a plan by the id of one of its profiles, and leaves a name it does not know to letters', () => {
    expect(['claudeAgent_work', 'codex-2', 'Antigravity'].map(planLogo)).toEqual(['claude', 'openai', 'antigravity']);
    expect(['pipeline', 'acpRegistry', '', 'constructor'].map(planLogo)).toEqual([null, null, null, null]);
    expect(['github-enterprise', 'constructor'].map(toolLogo)).toEqual([null, null]);
    expect(renderToStaticMarkup(<ToolLogo id="acme" name="Acme Desk" />)).toMatch(/data-logo="initials"[^>]*>AD</);
    expect(renderToStaticMarkup(<PlanLogo driver="acme" name="acme" />)).toMatch(/data-logo="initials"[^>]*>Ac</);
    // Two letters do not fit a tile as small as text.
    expect(renderToStaticMarkup(<PlanLogo driver="acme" name="acme" size={18} />)).toMatch(/font-size:9px[^>]*>Ac</);
    expect(renderToStaticMarkup(<PlanLogo driver="acme" name="acme" size={14} />)).toMatch(/font-size:9px[^>]*>A</);
  });

  it('keeps the source and terms of every file, and no file that nothing draws', () => {
    const sources = read('SOURCES.md').split(/^### /m).slice(1);
    for (const file of files) {
      const section = sources.filter((text) => text.split('\n')[0].includes(`\`${file}\``));
      expect(section, `${file} in SOURCES.md`).toHaveLength(1);
      expect(section[0], file).toMatch(/- From: [^]*https:\/\/[^]*- Terms: [^]*- Changed: /);
    }
    const used = Object.values(MARKS).flatMap((mark) => (mark.dark ? [mark.file, mark.dark] : [mark.file]));
    expect(used.map((address) => addresses.get(address)).sort()).toEqual([...files].sort());
  });

  it.each(files)('%s is artwork only: no script, no text and nothing from another address', (file) => {
    const svg = read(`files/${file}`);
    expect(svg).toMatch(/viewBox=/);
    expect(svg).not.toMatch(/<(script|text|foreignObject|style[^>]*>[^<]*@import)|\son\w+=|javascript:/i);
    expect(svg.replaceAll(/xmlns(:xlink)?="[^"]+"/g, '').replaceAll(/data:image\/[a-z]+;base64,[\w+/=\s]+/g, '')).not.toMatch(/(https?:)?\/\/[a-z]/i);
  });

  it('can be seen on light and on dark screens', () => {
    /** How bright each colour in a file is, from 0 for black to 1 for white. */
    const brightness = (address: string) =>
      [...read(`files/${addresses.get(address)}`).matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b|\b(white|black)\b/gi)].map(([, hex, word]) => {
        const full = word ? (word.toLowerCase() === 'white' ? 'ffffff' : '000000') : hex.length === 3 ? hex.replace(/./g, '$&$&') : hex;
        const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      });
    for (const [id, mark] of Object.entries(MARKS)) {
      if (mark.tile) continue;
      expect(Math.min(...brightness(mark.file)), `${id} on light`).toBeLessThan(0.75);
      if (mark.dark) expect(Math.max(...brightness(mark.dark)), `${id} on dark`).toBeGreaterThan(0.7);
      else expect(Math.max(...brightness(mark.file)), `${id} on dark`).toBeGreaterThan(0.3);
    }
  });
});
