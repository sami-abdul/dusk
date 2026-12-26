import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

type Rgba = { r: number; g: number; b: number; a: number };
type Theme = 'light' | 'dark';

const css = fs.readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

/** Collect the custom properties declared in every top-level block with exactly this selector. */
function readBlocks(selector: string): Map<string, string> {
  const vars = new Map<string, string>();
  const re = /(^|\n)([^{}\n][^{}]*)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const selectors = m[2]
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((s) => s.trim());
    if (!selectors.includes(selector)) continue;
    const body = m[3].replace(/\/\*[\s\S]*?\*\//g, '');
    for (const decl of body.split(';')) {
      const idx = decl.indexOf(':');
      if (idx === -1) continue;
      const name = decl.slice(0, idx).trim();
      if (!name.startsWith('--')) continue;
      vars.set(name, decl.slice(idx + 1).trim());
    }
  }
  return vars;
}

const lightVars = readBlocks(':root');
const darkVars = new Map([...lightVars, ...readBlocks('.dark')]);

function resolve(theme: Theme, token: string, depth = 0): string {
  const vars = theme === 'light' ? lightVars : darkVars;
  const raw = vars.get(token);
  if (raw === undefined) throw new Error(`Token ${token} is not defined for ${theme}`);
  const ref = raw.match(/^var\((--[\w-]+)\)$/);
  if (ref) {
    if (depth > 8) throw new Error(`Token ${token} resolves in a loop`);
    return resolve(theme, ref[1], depth + 1);
  }
  return raw;
}

function parseColor(value: string): Rgba {
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: 1,
    };
  }
  const fn = value.match(/^rgba?\(([^)]+)\)$/i);
  if (fn) {
    const parts = fn[1]
      .replace(/[,/]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
      return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
    }
  }
  throw new Error(`Cannot parse colour "${value}"`);
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a);
  const mix = (t: number, b: number) => (t * top.a + b * bottom.a * (1 - top.a)) / (a || 1);
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
}

function luminance({ r, g, b }: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Contrast of `fg` over the stacked `layers` (bottom first). */
function contrast(theme: Theme, fg: string, layers: string[]): number {
  let bg = parseColor(resolve(theme, layers[0]));
  for (const layer of layers.slice(1)) bg = over(parseColor(resolve(theme, layer)), bg);
  const text = over(parseColor(resolve(theme, fg)), bg);
  const l1 = luminance(text);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const SURFACES = ['--canvas', '--rail', '--surface', '--surface-raised', '--surface-subtle', '--selected'];
/** Where a tinted pill or wash can sit. */
const PILL_BASES = ['--canvas', '--rail', '--surface', '--surface-raised', '--selected'];

interface Pair {
  label: string;
  fg: string;
  layers: string[];
}

const pairs: Pair[] = [];
const add = (label: string, fg: string, layers: string[]) => pairs.push({ label, fg, layers });

for (const surface of SURFACES) {
  add(`body text on ${surface}`, '--ink', [surface]);
  add(`secondary text on ${surface}`, '--ink-secondary', [surface]);
  add(`small and muted text on ${surface}`, '--ink-tertiary', [surface]);
  add(`Fluid muted text on ${surface}`, '--muted-foreground', [surface]);
  add(`link and brand text on ${surface}`, '--brand-ink', [surface]);
  add(`urgent text on ${surface}`, '--u-urgent-ink', [surface]);
  add(`high text on ${surface}`, '--u-high-ink', [surface]);
  add(`normal text on ${surface}`, '--u-normal-ink', [surface]);
  add(`low text on ${surface}`, '--u-low-ink', [surface]);
  add(`success text on ${surface}`, '--ok-ink', [surface]);
  add(`destructive text on ${surface}`, '--destructive', [surface]);
}

for (const base of PILL_BASES) {
  add(`Urgent pill on ${base}`, '--u-urgent-ink', [base, '--u-urgent-soft']);
  add(`High pill on ${base}`, '--u-high-ink', [base, '--u-high-soft']);
  add(`Normal pill on ${base}`, '--u-normal-ink', [base, '--u-normal-soft']);
  add(`Low pill on ${base}`, '--u-low-ink', [base, '--u-low-soft']);
  add(`Success pill on ${base}`, '--ok-ink', [base, '--ok-soft']);
  add(`Brand pill and counter on ${base}`, '--brand-ink', [base, '--brand-soft']);
  add(`ask text on the urgent wash over ${base}`, '--ink', [base, '--u-urgent-soft']);
  add(`secondary text on the urgent wash over ${base}`, '--ink-secondary', [base, '--u-urgent-soft']);
  add(`row text on hover over ${base}`, '--ink-secondary', [base, '--hover']);
  add(`small text on hover over ${base}`, '--ink-tertiary', [base, '--hover']);
}
add('Urgent pill on active surface row', '--u-urgent-ink', ['--surface', '--active', '--u-urgent-soft']);
add('High pill on active surface row', '--u-high-ink', ['--surface', '--active', '--u-high-soft']);
add('Normal pill on active surface row', '--u-normal-ink', ['--surface', '--active', '--u-normal-soft']);
add('Low pill on active surface row', '--u-low-ink', ['--surface', '--active', '--u-low-soft']);

// What an agent finished, on the Workstreams page. The highlight of the mouse lies under its row, and a chosen one has the wash twice
for (const layers of [['--done-soft'], ['--hover', '--done-soft'], ['--done-soft', '--done-soft']]) {
  for (const ink of ['--ink', '--ink-secondary']) add(`${ink} of finished work`, ink, ['--surface', ...layers]);
}
add('Done, its number and Looks good', '--on-done', ['--done']);

// When the person is needed next: in a row under the mouse, and in the line over the list, which has the wash of the brand
for (const ink of ['--brand-ink', '--u-urgent-ink']) add(`${ink} of a day in a row under the mouse`, ink, ['--surface', '--hover']);
for (const ink of ['--ink', '--ink-secondary', '--u-urgent-ink']) add(`${ink} in the line over the list`, ink, ['--surface', '--brand-soft']);

// Buttons
add('primary button label', '--primary-foreground', ['--primary']);
add('brand button label', '--on-brand', ['--brand']);
add('solid urgent button label', '--on-urgent', ['--u-urgent-strong']);
add('secondary button label', '--secondary-foreground', ['--secondary']);
add('Fluid accent fill label', '--accent-foreground', ['--accent']);
add('Fluid tinted button label on the workspace', '--foreground', ['--surface', '--tint']);
add('Fluid tinted button label on the rail', '--foreground', ['--rail', '--tint']);

// Chat bubbles
add('contact and agent bubble text', '--ink', ['--bubble-in']);
add('contact and agent bubble meta', '--ink-tertiary', ['--bubble-in']);
add('operator bubble text', '--ink', ['--bubble-out']);
add('operator bubble meta', '--ink-tertiary', ['--bubble-out']);
add('operator bubble link', '--brand-ink', ['--bubble-out']);
add('contact and agent bubble link', '--brand-ink', ['--bubble-in']);

describe('WCAG AA contrast for every text, button and pill pair', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`holds 4.5:1 in the ${theme} theme`, () => {
      const failures: string[] = [];
      for (const pair of pairs) {
        const ratio = contrast(theme, pair.fg, pair.layers);
        if (ratio < 4.5) {
          failures.push(
            `${pair.label}: ${pair.fg} on ${pair.layers.join(' + ')} is ${ratio.toFixed(2)}:1`
          );
        }
      }
      expect(failures).toEqual([]);
    });
  }

  it('keeps meter bars and status dots readable as non-text marks (3:1) on the queue surfaces', () => {
    const failures: string[] = [];
    for (const theme of ['light', 'dark'] as const) {
      for (const fill of ['--u-urgent-strong', '--u-normal', '--ok', '--brand']) {
        for (const surface of ['--rail', '--surface', '--selected']) {
          const ratio = contrast(theme, fill, [surface]);
          if (ratio < 3) failures.push(`${theme} ${fill} on ${surface} is ${ratio.toFixed(2)}:1`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('tells what is done from what is not in the bar of a workstream (3:1), whatever lies under its row', () => {
    // On the green of finished work the bar has a stronger ink and a weaker ground
    const bars = [
      ['--ink-tertiary', '--surface', '--hairline-strong'], ['--ink-tertiary', '--surface', '--hover', '--hairline-strong'], ['--ink-tertiary', '--selected', '--hairline-strong'],
      ['--ink-secondary', '--surface', '--done-soft', '--hairline'], ['--ink-secondary', '--surface', '--done-soft', '--done-soft', '--hairline'],
    ];
    const failures = (['light', 'dark'] as const).flatMap((theme) => bars.flatMap(([ink, ...under]) => {
      const ratio = contrast(theme, ink, under);
      return ratio < 3 ? `${theme} ${ink} on ${under.join(' + ')} is ${ratio.toFixed(2)}:1` : [];
    }));
    expect(failures).toEqual([]);
  });

  it('exposes the exact Soft Light and Soft Velvet Charcoal foundations', () => {
    expect(resolve('light', '--canvas')).toBe('#F7F5F0');
    expect(resolve('light', '--rail')).toBe('#F6F5F2');
    expect(resolve('light', '--surface')).toBe('#FEFEFE');
    expect(resolve('light', '--surface-raised')).toBe('#FFFFFF');
    expect(resolve('light', '--surface-subtle')).toBe('#F4F4F7');
    expect(resolve('light', '--selected')).toBe('#EAEEF7');
    expect(resolve('light', '--ink')).toBe('#12182A');
    expect(resolve('light', '--ink-secondary')).toBe('#4A5266');
    expect(resolve('light', '--ink-muted')).toBe('#767E94');
    expect(resolve('dark', '--canvas')).toBe('#1A1C1F');
    expect(resolve('dark', '--rail')).toBe('#202226');
    expect(resolve('dark', '--surface')).toBe('#24262A');
    expect(resolve('dark', '--surface-raised')).toBe('#2C2F34');
    expect(resolve('dark', '--surface-subtle')).toBe('#1F2125');
    expect(resolve('dark', '--selected')).toBe('#30333A');
    expect(resolve('dark', '--ink')).toBe('#EDEEF0');
    expect(resolve('dark', '--ink-secondary')).toBe('#B4B8C0');
    expect(resolve('dark', '--ink-muted')).toBe('#848993');
    expect(resolve('light', '--u-urgent')).toBe('#EE6018');
    expect(resolve('light', '--u-high')).toBe('#D97706');
    expect(resolve('light', '--u-normal')).toBe('#4E6FA8');
    expect(resolve('light', '--ok')).toBe('#2E8540');
    expect(resolve('dark', '--u-urgent')).toBe('#FF6B4A');
    expect(resolve('dark', '--u-high')).toBe('#F0A84B');
    expect(resolve('dark', '--u-normal')).toBe('#7FA6E0');
    expect(resolve('dark', '--ok')).toBe('#6DCB84');
  });
});
