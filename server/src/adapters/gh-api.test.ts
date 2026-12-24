import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ghApiCall } from './gh-api.js';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('gh api timeouts', () => {
  it('rejects with TimeoutError when gh is killed mid-answer instead of returning an empty 200', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-timeout-'));
    dirs.push(dir);
    const bin = path.join(dir, 'gh');
    fs.writeFileSync(bin, '#!/bin/sh\nprintf \'HTTP/2.0 200 OK\\r\\n\\r\\n{"data":{"viewer":\'\nsleep 5\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${dir}${path.delimiter}${process.env.PATH ?? '/usr/bin:/bin'}`);
    await expect(ghApiCall('graphql', undefined, '{ viewer { login } }', 150)).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
