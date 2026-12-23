/**
 * Runs the built server on a made-up inbox in a process of its own, so its processor time and memory
 * can be read from outside. `measure-speed.mjs` starts it with the settings in one JSON file and
 * talks to it over the IPC channel.
 */

import fs from 'node:fs';
import inspector from 'node:inspector/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// It ends with the script that started it, also while it is still starting.
if (!process.connected) process.exit(0);
process.on('disconnect', () => process.exit(0));

const settings = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const { createApp } = await import(pathToFileURL(path.join(settings.root, 'server', 'dist', 'index.js')).href);

const { app, sync, store } = await createApp({
  dbPath: settings.dbPath,
  uploadsDir: settings.uploadsDir,
  webDistDir: path.join(settings.root, 'web', 'dist'),
  configOverride: settings.config,
  onboardingAutoStart: false,
  connectors: { setup: { ghSignIn: async () => ({ installed: false, login: null }), readAgentFiles: () => [] } },
});
await app.listen({ port: settings.config.port, host: '127.0.0.1' });

const session = new inspector.Session();
session.connect();

const commands = {
  /** One full sync, as a press on Refresh makes it. */
  async sync() {
    const started = performance.now();
    await sync.syncNow(true);
    return { ms: performance.now() - started };
  },
  /** One pass of the timer, `times` in a row. */
  async pass({ times = 1 }) {
    const started = performance.now();
    for (let i = 0; i < times; i++) await sync.syncNow(true, { cached: true });
    return { ms: (performance.now() - started) / times };
  },
  async build({ times = 5 }) {
    const started = performance.now();
    let bytes = 0;
    for (let i = 0; i < times; i++) bytes = Buffer.byteLength(JSON.stringify(sync.buildSnapshot()));
    return { ms: (performance.now() - started) / times, bytes };
  },
  async memory({ collect = false }) {
    if (collect) {
      await session.post('HeapProfiler.enable');
      await session.post('HeapProfiler.collectGarbage');
    }
    return process.memoryUsage();
  },
  async profile({ on, file }) {
    if (on) {
      await session.post('Profiler.enable');
      await session.post('Profiler.setSamplingInterval', { interval: 500 });
      await session.post('Profiler.start');
      return {};
    }
    const { profile } = await session.post('Profiler.stop');
    fs.writeFileSync(file, JSON.stringify(profile));
    return { file };
  },
  async heap({ file }) {
    const fd = fs.openSync(file, 'w');
    const write = ({ params }) => fs.writeSync(fd, params.chunk);
    session.on('HeapProfiler.addHeapSnapshotChunk', write);
    await session.post('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    session.off('HeapProfiler.addHeapSnapshotChunk', write);
    fs.closeSync(fd);
    return { file };
  },
  async counts() {
    const cards = store.db.prepare('SELECT status, COUNT(*) AS n FROM cards GROUP BY status').all();
    return { cards: Object.fromEntries(cards.map((r) => [r.status, r.n])) };
  },
  async stop() {
    await app.close();
    setImmediate(() => process.exit(0));
    return {};
  },
};

process.on('message', async ({ id, name, args }) => {
  try {
    process.send({ id, result: await commands[name](args ?? {}) });
  } catch (error) {
    process.send({ id, error: String(error?.stack ?? error) });
  }
});
process.send({ ready: true });
