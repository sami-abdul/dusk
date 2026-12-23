import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { readFixturesAsProcesses, readFixturesInProcess } from './fixtures/in-process-reader.js';

/*
 * Every other server test reads T3's history through a stand-in script that runs inside the test
 * process. These compare its answer with the one a process of its own gives.
 */
let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-')); });
afterEach(() => { vi.useRealTimers(); fs.rmSync(folder, { recursive: true, force: true }); });

const NODE = '#!/usr/bin/env node\n';
const script = (body: string, mode = 0o755) => {
  const bin = path.join(folder, 't3-history');
  fs.writeFileSync(bin, body, { mode });
  return bin;
};
const read = (bin: string, ...args: string[]) => history.runReader({ t3HistoryBin: bin }, args, 10_000);

describe('A stand-in history reader run inside the test process', () => {
  it.each<[string, string, string[]]>([
    ['its arguments and output', "console.log(JSON.stringify(process.argv.slice(2)));", ['sql', '--json', "SELECT 'a b'"]],
    ['no rows with exit code 1', "process.stdout.write('[]'); process.exitCode = 1;", []],
    ['an error text with exit code 2', "console.error('database is locked'); process.exit(2);", []],
    ['nothing with exit code 1', 'process.exit(1);', []],
    ['nothing after its exit, also when it catches it', "try { process.exit(3); } catch { process.stdout.write('late'); process.exit(0); }", []],
    ['a file beside it', "console.log(require('node:fs').readFileSync(require('node:path').join(__dirname, 't3-history'), 'utf8').length);", []],
  ])('answers as a process of its own: %s', async (_what, body, args) => {
    const bin = script(NODE + body);
    const here = await read(bin, ...args);
    readFixturesAsProcesses();
    const own = await read(bin, ...args);
    expect({ code: here.code, out: here.stdout.trimEnd(), err: here.stderr.trimEnd(), failure: here.failure })
      .toEqual({ code: own.code, out: own.stdout.trimEnd(), err: own.stderr.trimEnd(), failure: own.failure });
  });

  it('fails with exit code 1 and the error text when it throws', async () => {
    const answer = await read(script(`${NODE}throw new Error('no such table');`));
    expect(answer).toMatchObject({ code: 1, stdout: '', failure: null });
    expect(answer.stderr).toContain('no such table');
  });

  it('reads a data file it requires again at each run', async () => {
    const data = path.join(folder, 'rows.json');
    const bin = script(`${NODE}console.log(JSON.stringify(require('./rows.json')));`);
    fs.writeFileSync(data, '[1]');
    expect((await read(bin)).stdout).toBe('[1]\n');
    fs.writeFileSync(data, '[2]');
    expect((await read(bin)).stdout).toBe('[2]\n');
  });

  it('answers while a test holds the clock', async () => {
    const bin = script(`${NODE}console.log('[]');`);
    vi.useFakeTimers();
    expect((await read(bin)).stdout).toBe('[]\n');
  });

  it('gives a server that closed no answer', async () => {
    const bin = script(`${NODE}console.log('[]');`);
    const server = { t3HistoryBin: bin };
    const waiting = history.runReader(server, [], 10_000);
    history.stopReaders(server);
    expect((await waiting).failure).toBe('stopped');
    expect((await history.runReader(server, [], 10_000)).failure).toBe('stopped');
  });

  it('starts a process for a script that waits for something', async () => {
    const answer = await read(script(`${NODE}setTimeout(() => console.log(process.pid), 1);`));
    expect(Number(answer.stdout)).toBeGreaterThan(1);
    expect(Number(answer.stdout)).not.toBe(process.pid);
  });

  it('starts a process for a program that is not a node script', async () => {
    expect((await read(script('#!/bin/sh\nprintf "$1"\n'), 'sql')).stdout).toBe('sql');
  });

  it.each([
    ['is missing', () => path.join(folder, 'missing')],
    ['may not be run', () => script(`${NODE}console.log('[]');`, 0o644)],
    ['is a folder', () => folder],
  ])('does not start a reader that %s', async (_why, bin) => {
    expect(await read(bin())).toEqual({ code: null, stdout: '', stderr: '', failure: 'spawn' });
  });

  it('runs again after a test removed it, and once however often it is asked for', async () => {
    const bin = script(`${NODE}console.log(typeof process.pid);`);
    vi.restoreAllMocks();
    expect((await read(bin)).stdout).toBe('number\n');
    readFixturesInProcess();
    readFixturesInProcess();
    expect((await read(bin)).stdout).toBe('undefined\n');
  });
});
