#!/usr/bin/env node
/**
 * Measures the built server and page on a made-up inbox with 5,000 threads and a month of use.
 *
 *   pnpm build && node scripts/measure-speed.mjs
 *
 * Options:
 *   --reader <file>     also read T3's history with this `t3-history`, as a host with the kit does, or
 *                       with the test rig's small one: --reader own
 *   --root <folder>     measure another build, such as an older one, instead of this checkout
 *   --template <file>   an empty history database made by a real T3, to measure on its own tables
 *   --seconds <n>       how long each quiet or busy stretch is measured (60)
 *   --only <names>      a comma list of: idle, busy, page, day
 *   --serve             measure nothing: keep the made-up inbox running, to look at it in a browser
 *   --day-passes <n>    how many passes stand in for a day of use (400)
 *   --profile <folder>  write a processor profile of each stretch there
 *   --node <flags>      start the server with these flags of Node.js, such as --max-old-space-size=512
 *   --out <file>        write the numbers as JSON
 *
 * Processor time is read from Linux's /proc and counts the programs the server starts. 100% is one
 * core. Nothing here reads a real T3, vault or account, and the server under test gets an empty
 * environment and a home of its own.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  LARGE, MACHINE_ID, historyWriter, makeThreads, pairing, startStandInT3, writeHistoryDatabase, writeMonthOfUse, writeVault,
} from './lib/large-inbox.mjs';
import { findFreePort, openBrowser, REPO_ROOT, sleep } from './lib/synthetic-app.mjs';
import { tempFolder } from './lib/temp-folder.mjs';

const { values: options } = parseArgs({
  options: {
    reader: { type: 'string' }, root: { type: 'string', default: REPO_ROOT }, template: { type: 'string' },
    seconds: { type: 'string', default: '60' }, only: { type: 'string', default: 'idle,busy,page,day' },
    'day-passes': { type: 'string', default: '400' }, profile: { type: 'string' }, out: { type: 'string' },
    serve: { type: 'boolean', default: false }, node: { type: 'string', default: '' },
  },
});
const SECONDS = Number(options.seconds);
/** A page that connects gets one full read of T3 first. That is measured as a sync, not as a stretch. */
const SETTLE_MS = 15_000;
/** The phone's address in the made-up tailnet. Dusk compresses what it sends there. */
const PHONE = '100.64.0.2';
const STRETCHES = new Set(options.only.split(','));
const root = path.resolve(options.root);
const results = {};
const note = (name, value) => {
  results[name] = value;
  console.log(`${name}: ${typeof value === 'object' ? JSON.stringify(value) : value}`);
};
const round = (n, digits = 1) => Number(n.toFixed(digits));
const mb = (bytes) => round(bytes / 1024 / 1024);
const kb = (bytes) => round(bytes / 1024);

/** Processor seconds of a process, and of the programs it started and that ended. */
function processorSeconds(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ').map(Number);
  // utime, stime, cutime and cstime, in ticks of 10 ms.
  return { own: (fields[11] + fields[12]) / 100, started: (fields[13] + fields[14]) / 100 };
}

function residentBytes(pid) {
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  const read = (name) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(status)?.[1] ?? 0) * 1024;
  return { now: read('VmRSS'), peak: read('VmHWM') };
}

/** Starts the server under test and waits until it listens. `cleanups` ends it, from its first moment on. */
async function startServer(settingsFile, home, line, cleanups) {
  const flags = options.node.split(' ').filter(Boolean);
  const child = spawn(process.execPath, [...flags, path.join(import.meta.dirname, 'lib', 'large-inbox-server.mjs'), settingsFile], {
    env: { HOME: home, PATH: path.join(home, 'bin'), COMMAND_INBOX_CONFIG: path.join(home, 'none.json'), TZ: 'UTC' },
    // After a kill of this script it still writes to its folder for a moment, so it holds the line too.
    stdio: ['ignore', 'pipe', 'pipe', 'ipc', line], cwd: home,
  });
  const log = fs.createWriteStream(path.join(home, 'server.log'), { flags: 'a' });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  const gone = new Promise((resolve) => child.once('exit', resolve));
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    child.send({ id: 'stop', name: 'stop' }, () => {}); // Ctrl+C may have ended it a moment ago.
    const slow = setTimeout(() => child.kill('SIGKILL'), 8000);
    await gone;
    clearTimeout(slow);
  });
  const waiting = new Map();
  let next = 0;
  child.on('message', (message) => {
    const wait = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) wait?.reject(new Error(message.error));
    else wait?.resolve(message.result);
  });
  const started = performance.now();
  await new Promise((resolve, reject) => {
    waiting.set('start', { resolve, reject });
    child.on('message', (message) => { if (message.ready) resolve(); });
    child.once('exit', (code, signal) => {
      const lines = fs.readFileSync(path.join(home, 'server.log'), 'utf8').trim().split('\n').slice(-20).join('\n');
      for (const wait of waiting.values()) wait.reject(new Error(`The server stopped with ${code ?? signal}:\n${lines}`));
      waiting.clear();
    });
  });
  waiting.delete('start');
  return {
    pid: child.pid, startMs: performance.now() - started,
    ask: (name, args) => new Promise((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode) return reject(new Error('The server is not running'));
      const id = ++next;
      waiting.set(id, { resolve, reject });
      child.send({ id, name, args });
    }),
  };
}

/** A page's live connection without a page: counts what it is sent, and can stop reading. */
function listen(baseUrl, { stall = false } = {}) {
  const seen = { events: {}, bytes: {}, largest: {}, total: 0 };
  let rest = '';
  const request = http.get(`${baseUrl}/api/events?changes=1`, { headers: { Accept: 'text/event-stream' } });
  request.on('error', () => {});
  request.on('response', (response) => {
    if (stall) return response.pause();
    response.setEncoding('utf8');
    response.on('error', () => {});
    response.on('data', (chunk) => {
      rest += chunk;
      let end;
      while ((end = rest.indexOf('\n\n')) >= 0) {
        const block = rest.slice(0, end);
        rest = rest.slice(end + 2);
        const name = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
        seen.events[name] = (seen.events[name] ?? 0) + 1;
        seen.bytes[name] = (seen.bytes[name] ?? 0) + block.length;
        seen.largest[name] = Math.max(seen.largest[name] ?? 0, block.length);
        seen.total += block.length;
      }
    });
  });
  return { seen, close: () => request.destroy() };
}

async function main() {
  // It goes when this script has ended and not before, because after Ctrl+C the measuring runs on for a moment.
  const { dir, line } = tempFolder('inbox-speed-');
  const cleanups = [];
  // Ctrl+C and a stop from outside end what was started too, and keep the numbers so far.
  let signal = null;
  const stopped = new Promise((resolve) => {
    for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => { signal = name; resolve(); });
  });
  try {
    await Promise.race([run(dir, line, cleanups, () => signal), stopped]);
  } finally {
    for (const clean of cleanups.reverse()) await clean().catch((err) => console.error('Could not clean up:', err));
    if (options.out) fs.writeFileSync(options.out, JSON.stringify(results, null, 2));
  }
  // What was being measured may still wait for something that is gone now.
  if (signal) process.exit(options.serve ? 0 : 1);
}

async function run(dir, line, cleanups, stopped) {
  const now = Date.now();
  const inbox = makeThreads(now);
  const home = path.join(dir, 'home');
  const data = path.join(dir, 't3', 'userdata');
  for (const folder of [path.join(home, 'bin'), data, path.join(dir, 'uploads'), path.join(dir, 'kit')]) fs.mkdirSync(folder, { recursive: true });
  const history = path.join(data, 'statev2.sqlite');
  const standIn = await startStandInT3(inbox);
  cleanups.push(async () => standIn.stop());
  fs.writeFileSync(path.join(data, 'environment-id'), MACHINE_ID);
  fs.writeFileSync(path.join(data, 'server-runtime.json'), JSON.stringify({ port: standIn.port }));
  let reader = options.reader ? path.resolve(options.reader) : path.join(home, 'no-reader');
  if (options.reader === 'own') {
    reader = path.join(home, 'bin', 't3-history');
    const program = path.join(REPO_ROOT, 'scripts', 't3-rig', 'machine', 't3-history.mjs');
    fs.writeFileSync(reader, `#!/bin/sh\nexec '${process.execPath}' --disable-warning=ExperimentalWarning '${program}' "$@"\n`, { mode: 0o755 });
  }
  const device = (ID, address) => ({ ID, UserID: 1, TailscaleIPs: [address], Online: true });
  const tailnet = JSON.stringify({ Self: device('laptop', '100.64.0.1'), Peer: { phone: device('phone', PHONE) }, User: { 1: { LoginName: 'dana@team.example' } } });
  fs.writeFileSync(path.join(home, 'bin', 'tailscale'), `#!/bin/sh\nprintf %s '${tailnet}'\n`, { mode: 0o755 });
  if (options.reader) {
    writeHistoryDatabase(history, inbox, now, LARGE, options.template ?? null);
    note('history database, MB', mb(fs.statSync(history).size));
  }
  writeVault(path.join(dir, 'vault'), now);

  const dist = (file) => import(pathToFileURL(path.join(root, 'server', 'dist', file)).href);
  const [{ Store }, { EnvironmentStore }, { EnvironmentAskStore }] =
    await Promise.all([dist('db.js'), dist('t3-host/store.js'), dist('t3-host/asks.js')]);
  const dbPath = path.join(dir, 'data', 'command-inbox.sqlite');
  const store = new Store(dbPath);
  store.setMeta('starting_workspaces', 'work-personal');
  new EnvironmentAskStore(store.db);
  const environments = new EnvironmentStore(store.db, dbPath);
  const paired = pairing(standIn, now);
  environments.pair(paired.environment, 'local', paired.session);
  environments.bind(MACHINE_ID);
  writeMonthOfUse(store.db, inbox, now);
  store.close();
  note('database after a month of use, MB', mb(fs.statSync(dbPath).size));

  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const settingsFile = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({
    root, dbPath, uploadsDir: path.join(dir, 'uploads'),
    config: {
      port, host: '127.0.0.1', tailscaleUrl: baseUrl, apiToken: null, t3EnvironmentId: MACHINE_ID, t3DataDir: data,
      t3HistoryBin: reader, t3CliBin: path.join(home, 'no-t3'),
      t3WatchEntry: path.join(home, 'no-watch.js'), wattsonDir: path.join(dir, 'kit'), vaultDir: path.join(dir, 'vault'),
      linearEnvFile: path.join(home, 'no-linear.env'), planeEnvFile: path.join(home, 'no-plane.env'), operatorNames: ['Operator'],
      operatorEmail: 'operator@team.example', excludeThreadTitlePatterns: [], prReviewerRules: [], mediaRoots: [path.join(dir, 'uploads')],
    },
  }));

  const server = await startServer(settingsFile, home, line, cleanups);
  note('start to listening, ms', round(server.startMs, 0));
  const get = async (url) => {
    const started = performance.now();
    const response = await fetch(baseUrl + url);
    const text = await response.text();
    return { ms: performance.now() - started, bytes: Buffer.byteLength(text), json: () => JSON.parse(text) };
  };
  // The first read of T3 and the first full list take a while. Everything after is the daily state.
  const settled = performance.now();
  for (;;) {
    const state = (await get('/api/environments')).json();
    if (state.environments?.some((e) => e.id === MACHINE_ID && e.status === 'online') && standIn.stats.reads >= LARGE.unsettled - LARGE.running) break;
    if (performance.now() - settled > 120_000) throw new Error('The stand-in T3 was not read within two minutes');
    await sleep(250);
  }
  note('start to every thread read, ms', round(performance.now() - settled, 0));
  await server.ask('pass');
  await sleep(3000);
  const snapshot = await get('/api/snapshot');
  const first = snapshot.json();
  note('in the inbox', {
    open: first.cards.filter((c) => c.status === 'open').length, cards: first.cards.length,
    threads: first.workstreams.length, chats: first.comms.length,
  });
  note('T3 list, MB', mb(standIn.stats.listBytes));
  note('full state, KB', kb(snapshot.bytes));
  const parts = Object.entries(first).map(([key, value]) => [key, Buffer.byteLength(JSON.stringify(value) ?? '')]);
  note('full state by part, KB', Object.fromEntries(parts.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, kb(v)])));

  /** Measures one stretch of time: processor, memory and what `during` returns. */
  const stretch = async (name, seconds, during = () => sleep(seconds * 1000)) => {
    if (options.profile) await server.ask('profile', { on: true });
    const before = processorSeconds(server.pid);
    const started = performance.now();
    const extra = await during();
    const elapsed = (performance.now() - started) / 1000;
    const after = processorSeconds(server.pid);
    if (options.profile) {
      fs.mkdirSync(options.profile, { recursive: true });
      await server.ask('profile', { on: false, file: path.join(path.resolve(options.profile), `${name.replace(/[^a-z0-9]+/gi, '-')}.cpuprofile`) });
    }
    const own = ((after.own - before.own) / elapsed) * 100;
    const programs = ((after.started - before.started) / elapsed) * 100;
    note(name, { 'core %': round(own + programs, 2), 'server %': round(own, 2), 'programs %': round(programs, 2), 'memory MB': mb(residentBytes(server.pid).now), ...extra });
  };
  /** Agents at work for a while: words ten times a second, steps, and a finished turn every ten seconds. */
  const work = async (seconds) => {
    const writer = options.reader ? historyWriter(history, inbox) : null;
    const end = performance.now() + seconds * 1000;
    const updates = standIn.stats.updates;
    for (let tick = 1; performance.now() < end; tick++) {
      standIn.stream();
      if (writer && tick % 5 === 0) writer.step();
      if (tick % 100 === 0) standIn.touch((writer?.finish() ?? inbox.threads[LARGE.running + LARGE.asks + (tick / 100) % 40]).id);
      await sleep(100);
    }
    writer?.close();
    return standIn.stats.updates - updates;
  };

  if (options.serve) {
    console.log(`Open ${baseUrl}. Agents are at work on ${LARGE.running} threads. Stop with Ctrl+C.`);
    while (!stopped()) await work(5);
    return;
  }

  note('one full sync', await server.ask('sync').then(({ ms }) => ({ ms: round(ms, 0) })));
  note('one pass of the timer', await server.ask('pass', { times: 3 }).then(({ ms }) => ({ ms: round(ms, 0) })));
  note('building the full state', await server.ask('build', { times: 10 }).then(({ ms }) => ({ ms: round(ms) })));
  const health = [];
  for (let i = 0; i < 10; i++) health.push((await get('/api/health')).ms);
  note('health answer, ms', round(health.sort((a, b) => a - b)[5]));

  if (STRETCHES.has('idle')) await stretch('nobody looks, T3 quiet', SECONDS);
  if (STRETCHES.has('busy')) await stretch('nobody looks, agents at work', SECONDS, async () => ({ updates: await work(SECONDS) }));
  if (STRETCHES.has('idle')) {
    const page = listen(baseUrl);
    await sleep(SETTLE_MS);
    const before = structuredClone(page.seen);
    await stretch('one page open, T3 quiet', SECONDS, async () => {
      await sleep(SECONDS * 1000);
      return { 'sent KB': kb(page.seen.total - before.total) };
    });
    note('first message to a page, KB', kb(before.largest.snapshot ?? before.total));
    page.close();
  }
  if (STRETCHES.has('busy')) {
    const page = listen(baseUrl);
    await sleep(SETTLE_MS);
    const before = structuredClone(page.seen);
    await stretch('one page open, agents at work', SECONDS, async () => {
      await work(SECONDS);
      const events = Object.fromEntries(Object.entries(page.seen.events).map(([k, n]) => [k, n - (before.events[k] ?? 0)]));
      return { 'sent KB per second': kb((page.seen.total - before.total) / SECONDS), events };
    });
    page.close();
  }
  if (STRETCHES.has('page')) await measurePage(baseUrl, work, server, cleanups);
  if (STRETCHES.has('day')) await measureDay(baseUrl, server, standIn, work);
  note('memory at the end, MB', { now: mb(residentBytes(server.pid).now), peak: mb(residentBytes(server.pid).peak) });
}

/** Where a person answers a card, and one that came over the link to a machine, whose answer goes out after a second look. */
const REPLY_BOX = '[data-composer-input] textarea, [data-linked-reply] textarea';

/**
 * Counts what a person feels: the time from each press until the frame that answers it, including
 * the wait for a page that is busy, and every task long enough to stall the page.
 */
const PAGE_PROBE = `(() => {
  const probe = window.__speed = { presses: [], tasks: [], firstRow: null };
  const after = (fn) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = fn; c.port2.postMessage(0); });
  for (const name of ['keydown', 'pointerdown', 'click']) {
    window.addEventListener(name, (e) => { const at = e.timeStamp; after(() => probe.presses.push([name, at, performance.now() - at])); }, { capture: true, passive: true });
  }
  new PerformanceObserver((list) => { for (const e of list.getEntries()) probe.tasks.push([Math.round(e.startTime), Math.round(e.duration)]); })
    .observe({ type: 'longtask', buffered: true });
  const seen = new MutationObserver(() => {
    if (!document.querySelector('[data-queue-row]')) return;
    seen.disconnect();
    after(() => { probe.firstRow = performance.now(); });
  });
  seen.observe(document, { childList: true, subtree: true });
})()`;

async function measurePage(baseUrl, work, server, cleanups) {
  const browser = await openBrowser();
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await browser.close();
  };
  cleanups.push(close);
  const { cdp } = browser;
  const js = (expression) => cdp.evalJs(expression);
  try {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_PROBE });
    let transferred = 0;
    let streamed = 0;
    cdp.on('Network.loadingFinished', (e) => { transferred += e.encodedDataLength; });
    cdp.on('Network.dataReceived', (e) => { streamed += e.dataLength; });
    await cdp.setViewport({ width: 1440, height: 900 });

    const open = async (label, before = async () => {}) => {
      await cdp.send('Network.clearBrowserCache');
      await before();
      transferred = 0;
      streamed = 0;
      await cdp.send('Page.navigate', { url: baseUrl });
      await cdp.waitFor('window.__speed?.firstRow', 'the first row', 60_000);
      const at = await js('window.__speed.firstRow');
      await sleep(3000);
      const tasks = await js('window.__speed.tasks');
      note(`first screen, ${label}`, {
        ms: round(at, 0), 'loaded KB': kb(transferred), 'unpacked KB': kb(streamed), 'long tasks ms': tasks.reduce((sum, [, ms]) => sum + ms, 0),
        rows: await js(`document.querySelectorAll('[data-queue-row]').length`), nodes: await js(`document.querySelectorAll('*').length`),
      });
    };
    await open('laptop');
    await open('laptop again');
    await open('phone over a slow link', async () => {
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      await cdp.send('Network.setExtraHTTPHeaders', { headers: { 'X-Forwarded-For': PHONE } });
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 60, downloadThroughput: 1_250_000, uploadThroughput: 625_000 });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 3 });
    });
    await cdp.send('Network.setExtraHTTPHeaders', { headers: {} });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.setViewport({ width: 1440, height: 900 });
    await open('laptop, for the presses');

    /** The slowest answer to a press since the last call, and the longest task. */
    const since = async (from) => js(`(() => { const p = window.__speed; const from = ${from};
      const ms = p.presses.filter(([, at]) => at >= from).map(([, , ms]) => ms).sort((a, b) => a - b); const tasks = p.tasks.filter(([at]) => at >= from).map(([, ms]) => ms);
      return { middle: Math.round(ms[ms.length >> 1] ?? 0), slowest: Math.round(ms.at(-1) ?? 0), longest: Math.max(0, ...tasks), tasks: tasks.reduce((a, b) => a + b, 0) }; })()`);
    const press = async (count, act) => {
      const all = [];
      for (let i = 0; i < count; i++) {
        const from = await js('performance.now()');
        await act(i);
        await sleep(700);
        all.push(await since(from));
      }
      const slowest = all.map((r) => r.slowest).sort((a, b) => a - b);
      return { 'middle ms': slowest[Math.floor(slowest.length / 2)], 'slowest ms': slowest.at(-1), 'longest task ms': Math.max(...all.map((r) => r.longest)) };
    };
    const presses = async (when) => {
      note(`open a card, ${when}`, await press(8, async (i) => {
        // The first rows in turn, and not the one that is open.
        await js(`document.querySelectorAll('[data-queue-row]').forEach((row, at) => { row.dataset.measured = at === ${i + 1}; })`);
        await cdp.pointerClick('[data-queue-row][data-measured="true"]', 'row');
      }));
      note(`next card with the keyboard, ${when}`, await press(8, () => cdp.press('j')));
      const views = ['workstreams', 'comms', 'health', 'inbox'];
      note(`switch screens, ${when}`, await press(8, (i) => cdp.pointerClick(`[data-nav="${views[i % 4]}"]`, views[i % 4])));
      await cdp.pointerClick('[data-queue-row]', 'row');
      await cdp.waitFor(`document.querySelector('${REPLY_BOX}')`, 'the reply box');
      await cdp.pointerClick(REPLY_BOX, 'the reply box');
      const from = await js('performance.now()');
      const letters = 'The compact layout is fine, please keep it and ship';
      // A person does not wait for the page before the next letter.
      const pressed = [];
      for (const letter of letters) {
        pressed.push(cdp.press(letter));
        await sleep(60);
      }
      await Promise.all(pressed);
      await sleep(500);
      const typed = await js(`document.querySelector('${REPLY_BOX}').value`);
      const typing = await since(from);
      note(`typing ${letters.length} letters, ${when}`, { lost: letters.length - typed.length, 'middle letter ms': typing.middle, 'slowest letter ms': typing.slowest, 'longest task ms': typing.longest });
      // The reply is sent: the box empties and the thread shows the words at once, the card closes when T3 has them.
      const open = await js(`document.querySelectorAll('[data-queue-row]').length`);
      const twice = !(await js(`Boolean(document.querySelector('[data-composer-input]'))`));
      if (twice) await cdp.clickText('Review reply');
      const sentAt = await js('performance.now()');
      if (twice) await cdp.clickText('Confirm and send');
      else await cdp.press('Enter');
      await cdp.waitFor(`!document.querySelector('${REPLY_BOX}')?.value`, 'the reply to leave the box', 20_000);
      const left = await js('performance.now()');
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length < ${open}`, 'the answered card to close', 60_000);
      const closed = await js('performance.now()');
      note(`answer a card, ${when}`, { 'slowest ms': (await since(sentAt)).slowest, 'box empty ms': round(left - sentAt, 0), 'card closed ms': round(closed - sentAt, 0) });
      await js(`document.activeElement?.blur()`);
    };
    await presses('T3 quiet');
    const busy = work(75);
    await sleep(2000);
    await presses('agents at work');
    await busy;
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    await cdp.send('Performance.enable');
    // A card is open, so the server keeps up with its conversation too.
    const leftOpen = async (when, during) => {
      const [before, serverBefore, started] = [await metrics(), processorSeconds(server.pid), performance.now()];
      await during();
      const [after, serverAfter, seconds] = [await metrics(), processorSeconds(server.pid), (performance.now() - started) / 1000];
      const share = (from, to) => round(((to - from) / seconds) * 100);
      note(`page left open, ${when}`, {
        'core %': share(before.TaskDuration, after.TaskDuration), 'memory MB': mb(after.JSHeapUsedSize),
        'server %': share(serverBefore.own, serverAfter.own), 'programs %': share(serverBefore.started, serverAfter.started),
      });
    };
    await leftOpen('T3 quiet', () => sleep(20_000));
    await leftOpen('agents at work', () => work(30));
    note('page errors', browser.pageErrors.length);
  } finally {
    await close();
  }
}

/** A day in a few minutes: many passes, pages that come and go, one that stops reading, a lost T3. */
async function measureDay(baseUrl, server, standIn, work) {
  const passes = Number(options['day-passes']);
  const samples = [];
  const before = processorSeconds(server.pid);
  const stuck = listen(baseUrl, { stall: true });
  for (let i = 0; i < 20; i++) {
    const page = listen(baseUrl);
    await server.ask('pass', { times: Math.ceil(passes / 20) });
    await work(4);
    if (i % 5 === 4) {
      standIn.drop();
      await sleep(2000);
    }
    page.close();
    samples.push(mb(residentBytes(server.pid).now));
  }
  stuck.close();
  const after = processorSeconds(server.pid);
  const { heapUsed, external, arrayBuffers } = await server.ask('memory', { collect: true });
  note('a day of use, memory MB', { samples, peak: mb(residentBytes(server.pid).peak), 'in use': mb(heapUsed), 'outside the heap': mb(external + arrayBuffers), 'server s': round(after.own - before.own) });
}

await main();
