import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSourceAdapters, HostAdapterRegistry, type HostAdapterSet } from '../adapters/index.js';
import { createLanesAdapter } from '../adapters/lanes.js';
import { collectHealthAndUsage } from '../collectors/health.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import { VoiceService, type VoiceServiceOptions } from '../services/voice.js';
import type { RuntimeConfig } from '../types.js';

const NONE = { quota: false, watch: false, vault: false, voice: false, lanes: false };
const ALL = { quota: true, watch: true, vault: true, voice: true, lanes: true };
/** Words that would tell an operator about a tool this host never had. */
const OPTIONAL_TOOLS = /usage|quota|wattson|t3-watch|vault|whatsapp|whisper|dictation/i;

let home: string;
let running: Awaited<ReturnType<typeof createApp>> | undefined;

const inHome = (...parts: string[]) => path.join(home, ...parts);

function write(file: string, content: string, mode = 0o600): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
  return file;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'host-adapters-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', undefined);
  // T3's own variables move its folders; the host running the tests may set them.
  for (const name of ['T3_DATA_DIR', 'T3CODE_HOME', 'T3_CLI_BIN']) vi.stubEnv(name, undefined);
});

afterEach(async () => {
  await running?.app.close();
  running = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

/** A host with T3 and nothing else. Its reader answers every query with no rows. */
function t3OnlyConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  const history = write(
    inHome('t3-history.cjs'), "#!/usr/bin/env node\nprocess.stdout.write('[]');\nprocess.exitCode = 1;\n", 0o700
  );
  return { ...loadConfig(home), t3EnvironmentId: 'env-test', t3HistoryBin: history, ...overrides };
}

const VOICE_PACKAGES = ['av', 'ctranslate2', 'faster_whisper', 'numpy', 'onnxruntime'];
const voiceFiles = (): Required<Pick<VoiceServiceOptions, 'pythonBin' | 'scriptPath'>> => ({
  pythonBin: inHome('voice', 'bin', 'python'), scriptPath: inHome('voice', 'worker.mjs'),
});

async function start(overrides: Partial<RuntimeConfig> = {}) {
  running = await createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: inHome('no-web-build'),
    configOverride: t3OnlyConfig(overrides), voiceOptions: voiceFiles(),
  });
  return running;
}

function installQuota(config: RuntimeConfig, signedOut = false) {
  const at = new Date().toISOString();
  write(path.join(config.wattsonDir, 'usage', 'readings.jsonl'), `${JSON.stringify({
    at,
    accounts: [{
      name: 'acct-a', provider: 'claude', provider_id: 'claude_a', state: signedOut ? 'signed_out' : 'ok',
      can_serve: !signedOut, five_hour: 10, seven_day: 20, five_hour_resets: null, seven_day_resets: null,
    }],
  })}\n`);
  write(path.join(config.wattsonDir, 'health', 'latest.json'), JSON.stringify({
    at, checks: [{ name: 'units', state: 'ok', line: 'all units healthy' }],
  }));
}

const installWatch = (config: RuntimeConfig, script = "console.log('running, 3 checks, 0 failing');") =>
  write(config.t3WatchEntry, script);

function installVault(dir: string) {
  write(path.join(dir, '_index', 'source-sync-state.json'), JSON.stringify({
    sources: { 'gmail:primary': { status: 'ok', last_successful_ingestion: new Date().toISOString() } },
  }));
  const day = new Date(Date.now() - 60_000).toISOString().slice(0, 10);
  write(path.join(dir, 'meetings', `${day}-contact-a-whatsapp.md`), [
    '---', 'title: "Contact A on WhatsApp"', '---', '# Contact A on WhatsApp', '', '```text',
    `[${day} 00:00:01 +00:00] [id M1] Contact A: Can we launch on Monday?`, '```', '',
  ].join('\n'));
}

function installVoice(answer: Record<string, unknown> = { text: 'take the default', duration_seconds: 1.5, model: 'test' }) {
  const files = voiceFiles();
  write(files.scriptPath, `
    import readline from 'node:readline';
    console.log(JSON.stringify({ ready: true }));
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const job = JSON.parse(line);
      if (job.cmd === 'shutdown') process.exit(0);
      console.log(JSON.stringify({ id: job.id, ...${JSON.stringify(answer)} }));
    });
  `);
  fs.mkdirSync(path.dirname(files.pythonBin));
  fs.symlinkSync(process.execPath, files.pythonBin);
  for (const name of VOICE_PACKAGES) fs.mkdirSync(inHome('voice', 'lib', 'python3', 'site-packages', name), { recursive: true });
}

function dictate(app: NonNullable<typeof running>['app']) {
  const boundary = 'dictation';
  return app.inject({
    method: 'POST', url: '/api/voice/transcribe',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.webm"\r\nContent-Type: audio/webm\r\n\r\n`),
      Buffer.alloc(256, 1), Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}

describe('a host that has only T3', () => {
  it('syncs without naming any optional tool in a check, card or log line', async () => {
    const logged = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}));
    const { sync } = await start();
    const snapshot = await sync.syncNow();

    expect(snapshot.subscriptions).toEqual([]);
    expect(snapshot.comms).toEqual([]);
    expect(snapshot.cards).toEqual([]);
    expect(snapshot.voiceStatus).toMatchObject({ available: false, warm: false });
    expect(snapshot).not.toHaveProperty('lanes');
    expect(snapshot.health.map((check) => check.id)).toContain('host:local-resources');
    expect(snapshot.health.map((check) => `${check.id} ${check.name} ${check.summary}`).join('\n')).not.toMatch(OPTIONAL_TOOLS);
    expect(logged.flatMap((spy) => spy.mock.calls.flat()).join('\n')).not.toMatch(OPTIONAL_TOOLS);
  });

  it('names no project for a new thread once the history reader is gone', async () => {
    const { app, store, sync, config } = await start();
    store.replaceProjects([{ id: 'p-site', title: 'Northwind site', workspace: config.workspaces[0].id, defaultProvider: null, defaultModel: null }]);
    expect(sync.buildSnapshot().projects.map(({ title }) => title)).toEqual(['Northwind site']);
    fs.rmSync(config.t3HistoryBin);
    expect(sync.buildSnapshot().projects).toEqual([]);

    // A window that was open by then still has its Launch button.
    const launch = await app.inject({
      method: 'POST', url: '/api/threads/start', payload: { projectId: 'p-site', message: 'Build the winter sale page.' },
    });
    expect(launch.statusCode).toBe(503);
    expect(launch.json()).toEqual({
      error: 'T3\'s projects cannot be read right now. Nothing was sent to T3; try again shortly.', dispatchFailedBeforeDelivery: true,
    });
  });

  it('answers every read with nothing', async () => {
    const { quota, watch, vault } = createSourceAdapters(t3OnlyConfig());
    expect([quota.isAvailable(), watch.isAvailable(), vault.isAvailable()]).toEqual([false, false, false]);
    expect([quota.readUsage(), quota.readRouting(), quota.readFleetHealth()]).toEqual([null, null, null]);
    await expect(watch.readStatus()).resolves.toBeNull();
    expect([vault.readSourceSyncState(), vault.newestChatLogMs()]).toEqual([null, null]);
    expect(vault.collectComms()).toEqual({ items: [], scannedOk: false, supersededFiles: [] });
  });

  it('never takes an empty setting for the working directory', async () => {
    const config = t3OnlyConfig({ wattsonDir: '', t3WatchEntry: '', vaultDir: '' });
    installQuota({ ...config, wattsonDir: home });
    installVault(home);
    const previous = process.cwd();
    process.chdir(home);
    try {
      const { quota, watch, vault } = createSourceAdapters(config);
      expect([quota.isAvailable(), watch.isAvailable(), vault.isAvailable()]).toEqual([false, false, false]);
      expect([quota.readUsage(), quota.readFleetHealth(), vault.readSourceSyncState(), vault.newestChatLogMs()])
        .toEqual([null, null, null, null]);
      await expect(watch.readStatus()).resolves.toBeNull();
      expect(vault.collectComms().items).toEqual([]);
      expect(createLanesAdapter(config).isAvailable()).toBe(false);
    } finally {
      process.chdir(previous);
    }
  });

  it('says that dictation is not set up, and does not call it a failure', async () => {
    const { app } = await start();
    const response = await dictate(app);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'Voice is not set up on this host', capability: 'voice' });
  });
});

describe('GET /api/health', () => {
  it('keeps its earlier fields and adds one boolean for each tool', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true, syncedAt: expect.any(String), authRequired: false, capabilities: NONE,
    });
  });

  it('tells a client without a session which tools exist and nothing more about them', async () => {
    const { app, config } = await start({ apiToken: 'test-token', vaultDir: inHome('notes') });
    installQuota(config);
    installWatch(config);
    installVault(config.vaultDir);
    installVoice();
    expect((await app.inject({ method: 'GET', url: '/api/snapshot' })).statusCode).toBe(401);
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.json()).toEqual({
      ok: true, syncedAt: expect.any(String), authRequired: true, capabilities: ALL,
    });
    expect(response.body).not.toContain(home);
    expect(response.body).not.toContain('acct-a');
  });

  it('reports a tool whose check throws as missing', () => {
    const broken = { isAvailable: () => { throw new Error('disk error'); } };
    const registry = new HostAdapterRegistry({
      quota: broken, watch: broken, vault: broken, voice: broken, lanes: broken,
    } as unknown as HostAdapterSet);
    expect(registry.capabilities()).toEqual(NONE);
  });
});

describe('a tool that appears while the server is running', () => {
  it('is used by the next sync without a restart', async () => {
    const { app, sync, config } = await start({ vaultDir: inHome('notes') });
    expect((await sync.syncNow()).subscriptions).toEqual([]);

    installQuota(config);
    installWatch(config);
    installVault(config.vaultDir);
    installVoice();

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.json().capabilities).toEqual(ALL);
    const snapshot = await sync.syncNow();
    expect(snapshot.subscriptions.map((sub) => sub.name)).toEqual(['acct-a']);
    expect(snapshot.health.map((check) => check.id)).toEqual(
      expect.arrayContaining(['wattson:units', 'watch:t3-watch', 'connector:whatsapp-bridge'])
    );
    expect(snapshot.comms.map((item) => item.channel)).toEqual(['WhatsApp']);
    expect(snapshot.voiceStatus.available).toBe(true);
    expect(snapshot.lanes).toBe(true);

    const dictated = await dictate(app);
    expect(dictated.statusCode).toBe(200);
    expect(dictated.json()).toEqual({ ok: true, text: 'take the default', durationSeconds: 1.5, model: 'test' });
  });
});

describe('the watch bridge', () => {
  const ONE_FAILING = "console.log('running, 3 checks, 1 failing');";

  it('is asked once in five minutes', async () => {
    const config = t3OnlyConfig();
    const { watch } = createSourceAdapters(config);
    const { now } = Date;
    let minutes = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + minutes * 60_000);
    installWatch(config);
    const first = await watch.readStatus();
    expect(first).toMatchObject({ line: 'running, 3 checks, 0 failing', running: true });
    installWatch(config, ONE_FAILING);
    minutes = 4;
    // With the time at which the bridge said it.
    expect(await watch.readStatus()).toEqual(first);
    minutes = 6;
    expect(await watch.readStatus()).toMatchObject({ line: 'running, 3 checks, 1 failing' });
    installWatch(config);
    // Somebody set the clock back.
    minutes = -60;
    expect(await watch.readStatus()).toMatchObject({ line: 'running, 3 checks, 0 failing' });
  });

  it('is asked at once when a person presses Sync, and by no other sync', async () => {
    const { app, store, sync, config } = await start();
    const says = () => store.listHealthChecks().find(({ id }) => id === 'watch:t3-watch');
    installWatch(config);
    await sync.syncNow(false, { cached: true });
    const first = says();
    expect(first).toMatchObject({ state: 'ok', summary: 'running, 3 checks, 0 failing' });
    installWatch(config, ONE_FAILING);
    await sync.syncNow(false, { cached: true });
    await sync.syncNow();
    expect(says()).toEqual(first);
    await app.inject({ method: 'POST', url: '/api/sync', payload: { everything: true } });
    expect(says()).toMatchObject({ state: 'degraded', summary: 'running, 3 checks, 1 failing' });
  });

  it.each([
    ['does not answer', 'process.exit(3);'],
    ['says that it does not run', "console.log('stopped');"],
  ])('is asked again by each sync while it %s', async (_what, script) => {
    const { store, sync, config } = await start();
    const state = async () => {
      await sync.syncNow(false, { cached: true });
      return store.listHealthChecks().find(({ id }) => id === 'watch:t3-watch')?.state;
    };
    installWatch(config, script);
    expect(await state()).toBe('degraded');
    installWatch(config);
    expect(await state()).toBe('ok');
  });

  describe('while a question is still out', () => {
    /** Asks a bridge that says what its start is told, however long that start takes. */
    function bridge() {
      const config = t3OnlyConfig();
      const { watch } = createSourceAdapters(config);
      installWatch(config, 'console.log(process.env.BRIDGE_SAYS);');
      const ask = (line: string) => {
        vi.stubEnv('BRIDGE_SAYS', line);
        return watch.readStatus();
      };
      return { watch, ask };
    }

    it('gives a person who presses Sync a line of their own', async () => {
      const { watch, ask } = bridge();
      const older = ask('running, 3 checks, 1 failing');
      watch.forgetStatus();
      await older;
      expect(await ask('running, 3 checks, 0 failing')).toMatchObject({ line: 'running, 3 checks, 0 failing' });
    });

    it('keeps the newer line, whatever comes of the older question', async () => {
      const { watch, ask } = bridge();
      const older = ask('stopped');
      watch.forgetStatus();
      const newer = ask('running, 3 checks, 0 failing');
      expect([(await older)?.line, (await newer)?.line]).toEqual(['stopped', 'running, 3 checks, 0 failing']);
      expect(await ask('running, 3 checks, 1 failing')).toEqual(await newer);
    });
  });
});

describe('a tool that is installed but broken', () => {
  it('throws from the adapter, so it is never mistaken for a missing one', async () => {
    const config = t3OnlyConfig({ vaultDir: inHome('notes') });
    write(path.join(config.wattsonDir, 'usage', 'readings.jsonl'), '{"accounts": [');
    write(path.join(config.wattsonDir, 'usage', 'routing.json'), '{');
    write(path.join(config.wattsonDir, 'health', 'latest.json'), '{');
    write(path.join(config.vaultDir, '_index', 'source-sync-state.json'), '{');
    installWatch(config, 'process.exit(3);');
    const { quota, watch, vault } = createSourceAdapters(config);
    expect([quota.isAvailable(), watch.isAvailable(), vault.isAvailable()]).toEqual([true, true, true]);
    expect(() => quota.readUsage()).toThrow();
    expect(() => quota.readRouting()).toThrow();
    expect(() => quota.readFleetHealth()).toThrow();
    expect(() => vault.readSourceSyncState()).toThrow();
    await expect(watch.readStatus()).rejects.toThrow();

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await collectHealthAndUsage(config, new Map());
    expect(result.health).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'wattson:reader', state: 'degraded' }),
      expect.objectContaining({ id: 'watch:t3-watch', state: 'degraded' }),
    ]));
    expect(result.alertCards).toEqual([]);
    expect(result.preserveSubscriptions).toBe(true);
  });

  it('keeps an open sign-in alert when the readings break and when they disappear', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sync, config } = await start();
    installQuota(config, true);
    const openAlerts = async () =>
      (await sync.syncNow()).cards.filter((card) => card.status === 'open').map((card) => card.sourceRef);
    expect(await openAlerts()).toEqual(['health:sub-auth:acct-a']);

    const readings = path.join(config.wattsonDir, 'usage', 'readings.jsonl');
    fs.writeFileSync(readings, 'not json\n');
    expect(await openAlerts()).toEqual(['health:sub-auth:acct-a']);
    fs.rmSync(config.wattsonDir, { recursive: true });
    expect(await openAlerts()).toEqual(['health:sub-auth:acct-a']);

    installQuota(config);
    expect(await openAlerts()).toEqual([]);
  });

  it('answers a failed dictation without internal details', async () => {
    const { app } = await start();
    installVoice({ error: `Invalid data found when processing input: ${home}` });
    const response = await dictate(app);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'Voice transcription failed' });
  });
});

describe('dictation setup', () => {
  it('is done when every package is in and the speech model has worked, not before', () => {
    installVoice();
    const voice = new VoiceService(home, voiceFiles());
    expect(voice.getStatus().available).toBe(true);
    for (const name of VOICE_PACKAGES) {
      const place = inHome('voice', 'lib', 'python3', 'site-packages', name);
      fs.renameSync(place, inHome('voice', 'arriving'));
      expect(voice.getStatus().available, `without ${name}`).toBe(false);
      fs.renameSync(inHome('voice', 'arriving'), place);
    }
    // The set-up command keeps this file while it loads the model, and leaves it when it is cut off.
    write(inHome('voice', 'preparing'), '');
    expect(voice.getStatus().available).toBe(false);
    fs.rmSync(inHome('voice', 'preparing'));
    expect(voice.getStatus().available).toBe(true);
  });
});

describe('the vault folder', () => {
  it('leaves an unrelated ~/vault alone', async () => {
    const note = write(inHome('vault', 'meetings', '2026-12-20-contact-b-whatsapp.md'), 'UNRELATED NOTE');
    const photo = write(inHome('vault', 'assets', 'photo.png'), 'UNRELATED NOTE');
    const opened = (['readdirSync', 'readFileSync', 'openSync'] as const).map((name) => vi.spyOn(fs, name));
    const { app, sync, config } = await start();
    expect(config.vaultDir).toBe('');
    expect(config.mediaRoots).toEqual([inHome('.t3', 'userdata', 'attachments')]);

    const snapshot = await sync.syncNow();
    expect(snapshot.comms).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json().capabilities.vault).toBe(false);
    for (const file of [note, photo]) {
      const served = await app.inject({ method: 'GET', url: `/api/media?path=${encodeURIComponent(file)}` });
      expect(served.statusCode).toBeGreaterThanOrEqual(400);
      expect(served.body).not.toContain('UNRELATED NOTE');
    }
    const touched = opened.flatMap((spy) => spy.mock.calls.map((call) => String(call[0])));
    expect(touched.filter((file) => file.startsWith(inHome('vault')))).toEqual([]);
  });

  it('uses the default folder when it carries the vault\'s own sync file', () => {
    installVault(inHome('vault'));
    const config = loadConfig(home);
    expect(config.vaultDir).toBe(inHome('vault'));
    expect(config.mediaRoots).toEqual([
      inHome('vault', 'meetings'), inHome('vault', 'assets'), inHome('.t3', 'userdata', 'attachments'),
    ]);
    expect(createSourceAdapters(config).vault.collectComms().items).toHaveLength(1);
  });

  it('uses a configured folder as it is, with or without the sync file', () => {
    write(inHome('.config', 'command-inbox', 'workspaces.json'), JSON.stringify({ vaultDir: inHome('notes') }));
    const config = loadConfig(home);
    expect(config.vaultDir).toBe(inHome('notes'));
    expect(config.mediaRoots).toContain(inHome('notes', 'meetings'));
    expect(createSourceAdapters(config).vault.isAvailable()).toBe(false);
    fs.mkdirSync(inHome('notes'));
    expect(createSourceAdapters(config).vault.isAvailable()).toBe(true);
  });

  it('can be switched off with an empty setting', () => {
    installVault(inHome('vault'));
    write(inHome('.config', 'command-inbox', 'workspaces.json'), JSON.stringify({ vaultDir: '' }));
    const config = loadConfig(home);
    expect(config.vaultDir).toBe('');
    expect(config.mediaRoots).toEqual([inHome('.t3', 'userdata', 'attachments')]);
  });
});
