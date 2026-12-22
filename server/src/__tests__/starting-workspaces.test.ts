import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyWorkspace, STARTING_WORKSPACES_KEY } from '../config.js';
import { databaseHeldTables } from '../db.js';
import { createApp } from '../index.js';
import { DatabaseSync } from 'node:sqlite';

// The workspaces every earlier build started with, written out here so a change to the code's own copy
// cannot pass unnoticed.
const ORIGINAL = [
  {
    id: 'workspace-a', label: 'Primary Client', description: 'Isolated primary client delivery workstreams',
    threadTitlePatterns: ['^client-a', 'security', 'platform'], commsFilePatterns: ['client-a', 'missive'],
    trackerSources: ['plane'], isolated: true,
  },
  {
    id: 'workspace-b', label: 'Agency & Products', description: 'Services, products, and internal ops',
    threadTitlePatterns: ['services', 'launch', 'leads', 'tracker', 'vault'], commsFilePatterns: ['whatsapp', 'email'],
    trackerSources: ['linear'], isolated: false,
  },
  {
    id: 'personal', label: 'Personal', description: 'Personal threads and standalone notes',
    threadTitlePatterns: ['health', 'personal', 'diy'], commsFilePatterns: ['personal'], trackerSources: [], isolated: true,
  },
];

// Databases made by the builds at 29dae3b and 8dcd6a4 with `fixtures/inbox-databases/make-old-db.mjs`: one
// started and left alone, one with setup stopped on step 3. Each holds one card in each workspace.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'inbox-databases');

let root: string;
const file = (...parts: string[]) => path.join(root, ...parts);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-starting-workspaces-'));
  // No workspaces.json: the built-in workspaces apply. Nothing real is read.
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
  vi.stubEnv('T3CODE_HOME', file('t3home'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

async function start(dbPath: string) {
  const missing = (name: string) => file('missing-' + name);
  return createApp({
    dbPath, disableTimer: true, uploadsDir: file('uploads'),
    configOverride: {
      t3DataDir: missing('t3'), t3HistoryBin: missing('reader'), t3CliBin: missing('cli'), vaultDir: missing('vault'),
      wattsonDir: missing('wattson'), linearEnvFile: missing('linear.env'), planeEnvFile: missing('plane.env'), apiToken: null,
    },
  });
}

async function listed(server: Awaited<ReturnType<typeof start>>) {
  const snapshot = (await server.app.inject({ url: '/api/snapshot' })).json();
  return (snapshot.workspaces as { id: string; label: string }[]).map((ws) => [ws.id, ws.label]);
}

describe('the workspaces an inbox starts with', () => {
  it('a new install starts with Work and Personal, and what no pattern names goes to Work', async () => {
    const db = file('new.sqlite');
    let server = await start(db);
    expect(await listed(server)).toEqual([['work', 'Work'], ['personal', 'Personal']]);
    expect(classifyWorkspace(server.config, 'an unrelated thread title')).toBe('work');
    expect(classifyWorkspace(server.config, 'personal errands')).toBe('personal');
    expect(classifyWorkspace(server.config, 'linear', 'tracker')).toBe('work');
    expect(classifyWorkspace(server.config, 'plane', 'tracker')).toBe('work');
    await server.app.close();
    // The next start of the same inbox keeps them.
    server = await start(db);
    expect(await listed(server)).toEqual([['work', 'Work'], ['personal', 'Personal']]);
    await server.app.close();
  });

  it('a first start that stopped part way is still a new install on the next start', async () => {
    // Killed after the file was opened, before anything was written.
    const empty = file('empty.sqlite');
    fs.writeFileSync(empty, '');
    let server = await start(empty);
    expect(await listed(server)).toEqual([['work', 'Work'], ['personal', 'Personal']]);
    await server.app.close();
    // Killed during the migrations: the mark went in first, then some tables.
    const partial = file('partial.sqlite');
    expect(databaseHeldTables(partial, STARTING_WORKSPACES_KEY, 'work-personal')).toBe(false);
    const db = new DatabaseSync(partial);
    db.exec('CREATE TABLE half_made (id TEXT PRIMARY KEY)');
    db.close();
    server = await start(partial);
    expect(await listed(server)).toEqual([['work', 'Work'], ['personal', 'Personal']]);
    await server.app.close();
  });

  for (const name of ['29dae3b-untouched', '29dae3b-mid-setup', '8dcd6a4-untouched', '8dcd6a4-mid-setup']) {
    it(`an inbox made by ${name.replace('-', ' as ')} keeps its three workspaces, their rules and its cards`, async () => {
      const db = file(`${name}.sqlite`);
      fs.copyFileSync(path.join(FIXTURES, `${name}.sqlite`), db);
      for (let restart = 0; restart < 2; restart++) {
        const server = await start(db);
        expect(server.config.workspaces).toEqual(ORIGINAL);
        expect(await listed(server)).toEqual(ORIGINAL.map((ws) => [ws.id, ws.label]));
        // An unmatched thread and host alerts still go to the second workspace, as before.
        expect(classifyWorkspace(server.config, 'an unrelated thread title')).toBe('workspace-b');
        for (const ws of ORIGINAL) expect(server.store.getCardById(`old-card-${ws.id}`)?.workspace).toBe(ws.id);
        if (name.endsWith('mid-setup')) {
          const state = (await server.app.inject({ url: '/api/onboarding/state' })).json().state;
          expect(state).toMatchObject({ status: 'in_progress', currentStep: 3 });
        }
        await server.app.close();
      }
    });
  }

  it('workspaces.json still decides on a new install', async () => {
    fs.writeFileSync(file('workspaces.json'), JSON.stringify({
      workspaces: [{ id: 'mine', label: 'Mine', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [] }],
    }));
    vi.stubEnv('COMMAND_INBOX_CONFIG', file('workspaces.json'));
    let server = await start(file('new.sqlite'));
    expect(await listed(server)).toEqual([['mine', 'Mine']]);
    await server.app.close();
    // Dropping workspaces.json later gives this new inbox Work and Personal, not the original three.
    vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
    server = await start(file('new.sqlite'));
    expect(await listed(server)).toEqual([['work', 'Work'], ['personal', 'Personal']]);
    await server.app.close();
  });
});
