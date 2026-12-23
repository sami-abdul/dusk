import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { availableMemory } from '../adapters/memory.js';

const sysctl = path.join(os.homedir(), 'sysctl');
const answer = (line: string) => fs.writeFileSync(sysctl, `#!/bin/sh\n${line}\n`, { mode: 0o755 });

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(sysctl, { force: true });
});

describe('The memory of a Mac', () => {
  it('counts what macOS gives back when a program asks as free', async () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(16_000);
    vi.spyOn(os, 'freemem').mockReturnValue(300);
    answer('[ "$*" = "-n kern.memorystatus_level" ] && echo 75');
    expect(await availableMemory(sysctl)).toBe(12_000);
  });

  it.each(['exit 1', 'echo "unknown oid"', 'exit 0'])('is the number of Node.js when macOS has none (%s)', async (line) => {
    vi.spyOn(os, 'freemem').mockReturnValue(300);
    answer(line);
    expect(await availableMemory(sysctl)).toBe(300);
  });
});

it('Any other system is not asked', async () => {
  vi.spyOn(os, 'freemem').mockReturnValue(300);
  expect(await availableMemory(null)).toBe(300);
});
