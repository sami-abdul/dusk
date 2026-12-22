// Makes an inbox database with an earlier build. Usage: node make-old-db.mjs <repoRoot> <dbPath> <untouched|mid-setup>
// Every outside path points at files that do not exist; nothing real is read or written.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [repo, dbPath, kind] = process.argv.slice(2);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'old-inbox-'));
process.env.COMMAND_INBOX_CONFIG = path.join(tmp, 'missing.json');
process.env.T3CODE_HOME = path.join(tmp, 't3home');
for (const name of ['T3_DATA_DIR', 'T3_CLI_BIN', 'COMMAND_INBOX_HOST', 'COMMAND_INBOX_PORT', 'COMMAND_INBOX_API_TOKEN']) delete process.env[name];
try {
  const { createApp } = await import(pathToFileURL(path.join(repo, 'server/dist/index.js')).href);
  const missing = (n) => path.join(tmp, 'missing-' + n);
  const { app, store } = await createApp({
    dbPath, disableTimer: true, uploadsDir: path.join(tmp, 'uploads'),
    configOverride: {
      t3DataDir: missing('t3'), t3HistoryBin: missing('reader'), t3CliBin: missing('cli'), vaultDir: missing('vault'),
      wattsonDir: missing('wattson'), linearEnvFile: missing('linear.env'), planeEnvFile: missing('plane.env'), apiToken: null,
    },
  });
  if (kind === 'mid-setup') {
    const res = await app.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { currentStep: 3, expectedVersion: 0 } });
    console.log('setup', res.statusCode, res.body.slice(0, 120));
  }
  // One card in each original workspace, so the test can check the history stays where it was.
  for (const ws of ['workspace-a', 'workspace-b', 'personal']) {
    const id = 'old-card-' + ws;
    store.upsertCard({
      id, fingerprint: id, source: 'health', sourceRef: id, workspace: ws, kind: 'connector_alert', priority: 'high', basePriority: 'high',
      score: 50, title: 'Card in ' + ws, summary: 'Saved by an earlier build', body: 'Saved by an earlier build',
      status: 'open', askCreatedAt: new Date('2026-12-01T00:00:00Z').toISOString(), threadId: null, threadLink: null, threadTitle: null,
      sender: 'Health', channel: 'Health', buriedTurns: 0, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
      items: [{ ask: 'Card in ' + ws, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null, metadata: {},
    });
  }
  const snap = (await app.inject({ url: '/api/snapshot' })).json();
  console.log('workspaces', JSON.stringify((snap.workspaces ?? []).map((w) => [w.id, w.label])));
  console.log('setup state', (await app.inject({ url: '/api/onboarding/state' })).body.slice(0, 160));
  await app.close();
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
