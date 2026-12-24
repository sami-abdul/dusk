import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '@/lib/copy-text';

/** What the browser copies is what stands selected in the field that has the keyboard. */
function page({ worked = true, within = null as { appendChild: (field: Field) => void } | null } = {}) {
  const said: string[] = [];
  const body = { appendChild: (field: Field) => void said.push(`in the page: ${field.value}`) };
  const button = new Element();
  button.closest = () => within;
  button.focus = () => void said.push('focus is back');
  const field: Field = Object.assign(new Element(), {
    value: '', readOnly: false, style: {}, selected: null,
    focus: () => undefined,
    select: () => undefined,
    setSelectionRange: (from: number, to: number) => { field.selected = field.value.slice(from, to); },
    remove: () => void said.push('field is gone'),
  });
  vi.stubGlobal('document', {
    activeElement: button,
    body,
    createElement: () => field,
    execCommand: (what: string) => { said.push(`${what}: ${field.selected}`); return worked; },
  });
  return { said, field };
}
class Element {
  closest: (selector: string) => unknown = () => null;
  focus: () => void = () => undefined;
}
interface Field extends Element {
  value: string;
  readOnly: boolean;
  style: Record<string, string>;
  selected: string | null;
  select: () => void;
  setSelectionRange: (from: number, to: number) => void;
  remove: () => void;
}

describe('putting text on the clipboard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks the browser first', async () => {
    const { said } = page();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyText('Friday works')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('Friday works');
    expect(said).toEqual([]);
  });

  it('copies at an http address, where a browser has no clipboard', async () => {
    const { said, field } = page();
    vi.stubGlobal('navigator', {});
    expect(await copyText('Friday works')).toBe(true);
    expect(said).toEqual(['in the page: Friday works', 'copy: Friday works', 'field is gone', 'focus is back']);
    // Nothing that opens the keyboard of a phone or lets an iPhone zoom in
    expect([field.readOnly, field.style.fontSize]).toEqual([true, '16px']);
  });

  it('works inside an open window, which lets nothing outside it have the keyboard', async () => {
    const inside: string[] = [];
    const { said } = page({ within: { appendChild: (field) => void inside.push(field.value) } });
    vi.stubGlobal('navigator', {});
    expect(await copyText('Friday works')).toBe(true);
    expect(inside).toEqual(['Friday works']);
    expect(said[0]).toBe('copy: Friday works');
  });

  it('tries the older way when the browser says no, and is honest when that fails too', async () => {
    const { said } = page({ worked: false });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => { throw new Error('Not allowed'); }) } });
    expect(await copyText('Friday works')).toBe(false);
    expect(said).toContain('copy: Friday works');
    vi.stubGlobal('document', { activeElement: null });
    expect(await copyText('Friday works')).toBe(false);
  });

  it('is what every part of the app uses, because a clipboard of its own would be missing at an http address', () => {
    const web = new URL('../../', import.meta.url);
    const files = readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && !file.includes('__tests__'));
    const own = files.filter((file) => readFileSync(new URL(file, web), 'utf8').includes('navigator.clipboard'));
    // The code block comes from the component library, and has both ways too.
    expect(own.sort()).toEqual(['components/ui/code-block.tsx', 'lib/copy-text.ts']);
  });
});
