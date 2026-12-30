import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostRow } from '../collectors/health.js';
import { hostMemory } from '../adapters/memory.js';

const mac = { vmStat: path.join(os.homedir(), 'vm_stat'), sysctl: path.join(os.homedir(), 'sysctl') };
const answer = (file: string, line: string) => fs.writeFileSync(file, `#!/bin/sh\n${line}\n`, { mode: 0o755 });
/** What an Intel Mac with 14 GiB said while a program held 6 GiB and most of the rest held files that were read. */
const pages = `cat <<'END'
Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                                1200.
Pages active:                           1651507.
Pages inactive:                         1415578.
Pages speculative:                       235930.
Pages throttled:                              0.
Pages wired down:                        340788.
Pages purgeable:                          10000.
"Translation faults":                  27103261.
Pages copy-on-write:                     816367.
File-backed pages:                      1153434.
Anonymous pages:                        2149581.
Pages stored in compressor:                  50.
Pages occupied by compressor:                20.
Swapouts:                                     0.
END`;
const pressure = (level: number) => `[ "$*" = "-n kern.memorystatus_vm_pressure_level" ] && echo ${level}`;

beforeEach(() => {
  vi.spyOn(os, 'totalmem').mockReturnValue(14 * 1024 ** 3);
  vi.spyOn(os, 'freemem').mockReturnValue(1024 ** 3);
  answer(mac.vmStat, pages);
  answer(mac.sysctl, pressure(1));
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const file of Object.values(mac)) fs.rmSync(file, { force: true });
});

describe('The memory of a Mac', () => {
  it('is what Activity Monitor counts, without the files it keeps', async () => {
    expect(await hostMemory(mac)).toEqual({ used: (2_149_581 - 10_000 + 340_788 + 20) * 4096, short: false });
  });

  it.each([[2, false], [4, true]])('is short when macOS says so (level %d)', async (level, short) => {
    answer(mac.sysctl, pressure(level));
    const memory = await hostMemory(mac);
    expect(memory.short).toBe(short);
    const row = hostRow('Studio', new Date().toISOString(), memory, os.totalmem(), {
      processors: { busy: 4, total: 4 }, free: 0,
    });
    expect(row.state).toBe(short ? 'degraded' : 'ok');
    expect(row.summary).toBe('4 of 4 processors busy. 9 of 14 GB of memory in use. 0.0 GB of disk free.');
  });

  it.each([
    ['vm_stat', 'exit 1'], ['vm_stat', 'echo "another format"'], ['sysctl', 'exit 1'],
  ])('is the number of Node.js when %s does not answer (%s)', async (program, line) => {
    answer(path.join(os.homedir(), program), line);
    expect(await hostMemory(mac)).toEqual({ used: 13 * 1024 ** 3, short: true });
  });
});

it('Any other system is short when almost all of its memory is in use', async () => {
  expect(await hostMemory(null)).toEqual({ used: 13 * 1024 ** 3, short: true });
  vi.spyOn(os, 'freemem').mockReturnValue(2 * 1024 ** 3);
  expect(await hostMemory(null)).toEqual({ used: 12 * 1024 ** 3, short: false });
});
