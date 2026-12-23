import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { readFixturesAsProcesses, readFixturesInProcess } from './fixtures/in-process-reader.js';

/*
 * Every other server test reads T3's history through a stand-in script that runs inside the test
 * process. These compare its answer with the one a process of its own gives.
 */
let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-')); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fs.rmSync(folder, { recursive: true, force: true });
});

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
    ['nothing on its stdin', "console.log(JSON.stringify(require('node:fs').readFileSync(0, 'utf8')));", []],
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

  it('answers while a test holds the clock, with the time the test set', async () => {
    const bin = script(`${NODE}console.log(new Date().getFullYear());`);
    vi.useFakeTimers({ now: new Date('2031-05-05T12:00:00Z') });
    expect((await read(bin)).stdout).toBe('2031\n');
  });

  it('gives a server that closed no answer', async () => {
    const bin = script(`${NODE}console.log('[]');`);
    const server = { t3HistoryBin: bin };
    const waiting = history.runReader(server, [], 10_000);
    history.stopReaders(server);
    expect((await waiting).failure).toBe('stopped');
    expect((await history.runReader(server, [], 10_000)).failure).toBe('stopped');
  });

  it('leaves nothing behind for the next read: no variable it set and no database it left open', async () => {
    const database = path.join(folder, 'rows.sqlite');
    const before = new DatabaseSync(database);
    before.exec('CREATE TABLE rows (id)');
    before.close();
    const bin = script(
      `${NODE}process.env.SET_BY_A_READER = 'yes';
      const { DatabaseSync } = require('node:sqlite');
      new DatabaseSync(process.argv[2]).exec('BEGIN IMMEDIATE');`
    );
    expect((await read(bin, database)).code).toBe(0);
    expect(process.env.SET_BY_A_READER).toBeUndefined();
    const next = new DatabaseSync(database);
    expect(() => next.exec('INSERT INTO rows VALUES (1)')).not.toThrow();
    next.close();
  });

  it('fails a read that prints too much, or runs past its limit', async () => {
    const long = await read(script(`${NODE}console.log('x'.repeat(33 * 1024 * 1024));`));
    expect(long).toMatchObject({ code: null, failure: 'output' });
    const busy = script(`${NODE}const end = Date.now() + 5; while (Date.now() < end);`);
    expect(await history.runReader({ t3HistoryBin: busy }, [], 1)).toMatchObject({ code: null, failure: 'timeout' });
  });

  it.each([
    ['waits for a timer', 'setTimeout(() => console.log(process.argv.length), 1);'],
    ['waits for a callback', "require('node:fs').readFile(__filename, () => console.log(2));"],
    ['takes a callback out of its module', "const { readFile } = require('node:fs'); readFile(__filename, () => console.log(2));"],
    ['waits for a promise', "require('node:fs').promises.stat(__dirname).then(() => console.log(2));"],
    ['starts a program', "process.stdout.write(require('node:child_process').execFileSync('echo', ['2']));"],
    ['reads its input in pieces', "console.log(2 + require('node:fs').readSync(0, Buffer.alloc(9)));"],
    ['requires a file of its own', "console.log(require('./two.json'));"],
    ['asks what started it', 'if (require.main === module) console.log(2);'],
    ['asks for more of its process', 'if (process.pid !== PID) console.log(process.cwd() ? 2 : 0);'],
  ])('starts a process for a script that %s', async (_what, body) => {
    fs.writeFileSync(path.join(folder, 'two.json'), '2');
    const bin = script(NODE + body.replace('PID', String(process.pid)));
    expect(await read(bin)).toEqual({ code: 0, stdout: '2\n', stderr: '', failure: null });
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

  it.each([
    ['longer than a program can be given', 'x'.repeat(3 * 1024 * 1024)],
    ['with a character no program can be given', "SELECT 'a\0b'"],
  ])('does not start a reader for a query %s', async (_what, query) => {
    expect(await read(script(`${NODE}console.log('[]');`), query)).toEqual({ code: null, stdout: '', stderr: '', failure: 'spawn' });
  });

  it('leaves the reads to a test file that answers them itself', async () => {
    readFixturesAsProcesses();
    vi.spyOn(history, 'runReader').mockResolvedValue({ code: 0, stdout: 'its own rows', stderr: '', failure: null });
    readFixturesInProcess();
    expect((await read('no reader')).stdout).toBe('its own rows');
  });

  it('runs again after a test removed it, and once however often it is asked for', async () => {
    const bin = script(`${NODE}console.log(globalThis.TEST_PROCESS ?? 'its own');`);
    vi.stubGlobal('TEST_PROCESS', 'the test');
    vi.restoreAllMocks();
    expect((await read(bin)).stdout).toBe('its own\n');
    readFixturesInProcess();
    readFixturesInProcess();
    expect((await read(bin)).stdout).toBe('the test\n');
  });
});
