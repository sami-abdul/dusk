import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preprocessCSS, resolveConfig } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file: string) => readFileSync(`${root}src/${file}`, 'utf8');
const sizes = (css: string) => [...css.matchAll(/(--fs-[\w-]+):\s*([\d.]+)px/g)].map(([, name, px]) => [name, Number(px)] as const);

it('gives every text that can be under 12px a floor, and leaves the others as they are', async () => {
  const config = await resolveConfig({ root }, 'build', 'production');
  const { code } = await preprocessCSS('.a{font-size:11px}.b{font-size:9.5px}.c{font-size:12px}.d{font-size:0.9em}.e{font-size:1em}', `${root}src/any.css`, config);
  expect(code.replaceAll(/\s/g, '')).toBe('.a{font-size:max(11px,var(--least-text))}.b{font-size:max(9.5px,var(--least-text))}.c{font-size:12px}.d{font-size:max(0.9em,var(--least-text))}.e{font-size:1em}');
});

it('raises the floor for a finger alone, and with it every named size that is smaller', () => {
  const [mouse, finger] = read('touch.css').split('@media (pointer: coarse)');
  expect(mouse).toMatch(/--least-text: 0px;/);
  expect(finger).toMatch(/--least-text: 12px;/);
  const raised = Object.fromEntries(sizes(finger));
  const small = sizes(read('index.css')).filter(([, px]) => px < 12).map(([name]) => name);
  expect(small.length).toBeGreaterThan(0);
  expect(small.filter((name) => !(raised[name] >= 12))).toEqual([]);
});
