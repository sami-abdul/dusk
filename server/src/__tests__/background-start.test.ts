import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

// Run the real entry point against a tiny server in a disposable tree. Keep it
// under server/ so Node resolves the same shared package as the built app.
let root: string;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function launch(server: string) {
  root = mkdtempSync(path.join(import.meta.dirname, '../../.start-test-'));
  const dist = path.join(root, 'server/dist');
  mkdirSync(dist, { recursive: true });
  const entry = path.join(dist, 'start.mts');
  copyFileSync(path.join(import.meta.dirname, '../start.ts'), entry);
  writeFileSync(path.join(dist, 'index.js'), server);
  return spawnSync(process.execPath, [entry, '--background'], {
    cwd: root, encoding: 'utf8', timeout: 5000,
  });
}

it('reports the detached server process only after startup succeeds', () => {
  const result = launch(`
    import { writeFileSync } from "node:fs";
    export async function startServer() {
      writeFileSync('server.pid', String(process.pid));
      setTimeout(() => {}, 10000);
    }
  `);
  const pid = Number(readFileSync(path.join(root, 'server.pid'), 'utf8').trim());
  expect(pid).toBeGreaterThan(1);
  try {
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`process ID ${pid}`);
    process.kill(pid, 0);
  } finally {
    process.kill(pid, 'SIGTERM');
  }
});

it('reports an early exit and keeps the startup error in the log', () => {
  const result = launch('export async function startServer() { throw new Error("port busy"); }');
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain('process ID');
  expect(result.stderr).toContain('data/server.log');
  expect(readFileSync(path.join(root, 'data/server.log'), 'utf8')).toContain('port busy');
});
