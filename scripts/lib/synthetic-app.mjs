/**
 * Shared harness for the UI smoke test and the screenshot capture.
 *
 * Boots the built server on a loopback port against a throwaway directory: an in-memory database,
 * a synthetic vault read by the real Comms collector, stand-ins for the two T3 command-line tools,
 * and synthetic cards. Nothing here reads the operator's own config, vault or T3 history, and
 * every name is invented.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { tempFolder } from './temp-folder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

const PKT_OFFSET_MS = 5 * 3600 * 1000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export function findChromeBin() {
  const mac = (app, binary) => [
    path.join('/Applications', app, 'Contents', 'MacOS', binary),
    path.join(os.homedir(), 'Applications', app, 'Contents', 'MacOS', binary),
  ];
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    ...mac('Google Chrome.app', 'Google Chrome'),
    ...mac('Chromium.app', 'Chromium'),
    ...mac('Microsoft Edge.app', 'Microsoft Edge'),
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('Headless Chrome/Chromium binary not found. Set CHROME_BIN to run the UI checks.');
}

// ---------------------------------------------------------------------------
// Chrome over the DevTools protocol
// ---------------------------------------------------------------------------

/** The keys that write nothing, and the number Windows gives each. */
const KEY_CODES = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  Backspace: 8,
  ArrowUp: 38,
  ArrowDown: 40,
};
/** The keys for digits and signs on a US keyboard, with that number and what each writes. */
const SIGN_KEYS = Object.fromEntries([
  ['Space', 32, ' '], ['Semicolon', 186, ';:'], ['Equal', 187, '=+'], ['Comma', 188, ',<'], ['Minus', 189, '-_'],
  ['Period', 190, '.>'], ['Slash', 191, '/?'], ['Backquote', 192, '`~'], ['BracketLeft', 219, '[{'],
  ['Backslash', 220, '\\|'], ['BracketRight', 221, ']}'], ['Quote', 222, '\'"'],
  ...[...')!@#$%^&*('].map((sign, digit) => [`Digit${digit}`, 48 + digit, `${digit}${sign}`]),
].flatMap(([code, number, signs]) => [...signs].map((sign) => [sign, { code, number }])));

/** The key to press for `key`. Chrome goes by its number, and that of a sign is not its letter code: 46 is Delete, not a dot. */
function keyOf(key) {
  if (/^[a-z]$/i.test(key)) return { code: `Key${key.toUpperCase()}`, number: key.toUpperCase().charCodeAt(0) };
  return SIGN_KEYS[key] ?? { code: key.length === 1 ? '' : key, number: KEY_CODES[key] ?? 0 };
}

export class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method) ?? [];
        for (const fn of handlers) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    const arr = this.listeners.get(method) ?? [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 20000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const detail =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Page JS error: ${detail}`);
    }
    return res.result?.value;
  }

  async waitFor(predicateExpr, label, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const ok = await this.evalJs(`Boolean(document.body && (${predicateExpr}))`);
        if (ok) return;
      } catch {
        // The execution context resets while the page navigates
      }
      await sleep(80);
    }
    const bodyText = await this.evalJs(`(document.body?.innerText || '').slice(0, 600)`);
    throw new Error(`Timed out waiting for: ${label}\nPage text: ${bodyText}`);
  }

  /** Runs a step on the page as soon as what it needs is there, as a person waits for a screen to load. */
  async whenThere(step, label, timeoutMs = 8000) {
    for (const deadline = Date.now() + timeoutMs; ; await sleep(80)) {
      const done = await this.evalJs(step);
      if (done) return done;
      assert.ok(Date.now() < deadline, `Expected ${label}`);
    }
  }

  /** Clicks the first visible element the selector matches. */
  async click(selector, label = selector) {
    await this.whenThere(`(() => {
      const all = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const el = all.find((node) => node.getClientRects().length > 0) ?? null;
      if (!el) return false;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      el.click();
      return true;
    })()`, `a visible element to click: ${label}`);
  }

  /** Clicks the first visible button, tab, radio or menu item whose text contains the needle. */
  async clickText(text, scopeSelector = 'body') {
    await this.whenThere(`(() => {
      const needle = ${JSON.stringify(text.toLowerCase())};
      const scope = document.querySelector(${JSON.stringify(scopeSelector)});
      if (!scope) return false;
      const pool = Array.from(
        scope.querySelectorAll('button, [role="tab"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], a[href]')
      ).filter((node) => node.getClientRects().length > 0);
      const read = (node) => (node.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const found = pool.find((node) => read(node) === needle) ?? pool.find((node) => read(node).includes(needle));
      if (!found) return false;
      found.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      found.click();
      return true;
    })()`, `a visible control containing "${text}" inside ${scopeSelector}`);
  }

  /**
   * Presses the mouse at the point that `find` gives on the page, once two looks in a row give the same one.
   * What loads late moves the rest of the page, and a press at the old place hits something else.
   */
  async pressWhenStill(find, label) {
    let point = await this.whenThere(find, label);
    for (const deadline = Date.now() + 8000; ; ) {
      // The mouse is there before the second look, because what opens under it can move the page too.
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      await sleep(80);
      const now = await this.whenThere(find, label);
      if (now.x === point.x && now.y === point.y) break;
      assert.ok(Date.now() < deadline, `Expected it to stand still: ${label}`);
      point = now;
    }
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }

  /** A real pointer click at the centre of the element, for controls that listen to pointer events. */
  async pointerClick(selector, label = selector) {
    await this.pressWhenStill(`(() => {
      const all = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const el = all.find((node) => node.getClientRects().length > 0) ?? null;
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`, `a visible element to click: ${label}`);
  }

  /**
   * Drags what `from` matches onto `to`, with the mouse. A drag belongs to the desktop, and this browser has none,
   * so Chrome hands it over once it starts, and the rest of it is sent step by step.
   */
  async drag(from, to) {
    const middleOf = (selector) => this.whenThere(`(() => {
      const el = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((node) => node.getClientRects().length > 0);
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`, `a visible element to drag from or to: ${selector}`);
    const mouse = (type, point, more) => this.send('Input.dispatchMouseEvent', { type, ...point, ...more });
    let data = null;
    // One listener for every drag, or the ones before would hear this one too
    if (!this.dragged) this.on('Input.dragIntercepted', (event) => this.dragged(event.data));
    this.dragged = (started) => { data = started; };
    await this.send('Input.setInterceptDrags', { enabled: true });
    const start = await middleOf(from);
    await mouse('mouseMoved', start);
    await mouse('mousePressed', start, { button: 'left', clickCount: 1 });
    // A press turns into a drag after a few pixels
    for (let moved = 2; !data; moved += 2) {
      assert.ok(moved < 60, `Expected a drag to start at ${from}`);
      await mouse('mouseMoved', { x: start.x + moved, y: start.y }, { button: 'left', buttons: 1 });
      await sleep(30);
    }
    const end = await middleOf(to);
    for (const type of ['dragEnter', 'dragOver', 'drop']) await this.send('Input.dispatchDragEvent', { type, ...end, data });
    await this.send('Input.setInterceptDrags', { enabled: false });
    await mouse('mouseReleased', end, { button: 'left', clickCount: 1 });
  }

  /**
   * Picks a tab by its label. Tabs switch on pointer down rather than on click, so this is a
   * real pointer click. A tab draws its label once per weight, so its text can read doubled.
   */
  async selectTab(label, scopeSelector = 'body') {
    await this.pressWhenStill(`(() => {
      const needle = ${JSON.stringify(label.toLowerCase())};
      const scope = document.querySelector(${JSON.stringify(scopeSelector)});
      if (!scope) return null;
      const read = (node) => (node.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const el = Array.from(scope.querySelectorAll('[role="tab"]'))
        .filter((node) => node.getClientRects().length > 0)
        .find((node) => read(node) === needle || read(node) === needle + needle);
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`, `a visible tab labelled "${label}" inside ${scopeSelector}`);
  }

  /** Presses one key. `text` is filled in for printable keys so the page also gets the character. */
  async press(key, { shift = false, ctrl = false, meta = false } = {}) {
    const modifiers = (shift ? 8 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0);
    const printable = key.length === 1;
    const { code, number } = keyOf(key);
    const base = { key, code, modifiers, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number };
    const sendsText = (printable && !ctrl && !meta) || key === 'Enter';
    await this.send('Input.dispatchKeyEvent', {
      ...base,
      type: sendsText ? 'keyDown' : 'rawKeyDown',
      ...(sendsText ? { text: key === 'Enter' ? '\r' : key } : {}),
    });
    await this.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  }

  /** Types into whatever has focus, as one insertion. */
  async type(text) {
    await this.send('Input.insertText', { text });
  }

  async setViewport({ width, height, scale = 1, mobile = false }) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: scale,
      mobile,
    });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
    return filePath;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

/** Starts Chrome with a profile of its own. Both are gone after `close()`, and whenever this script ends. */
async function launchChrome(chromeBin, url, more) {
  const chrome = tempFolder('ci-e2e-chrome-', (userDataDir) => [
    chromeBin,
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--disable-extensions',
    // It would download new parts of itself into temp folders that nobody deletes
    '--disable-component-update',
    '--no-proxy-server',
    '--password-store=basic',
    '--use-mock-keychain',
    '--hide-scrollbars',
    '--remote-debugging-port=0',
    '--remote-allow-origins=*',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1440,900',
    ...more,
    url,
  ]);

  try {
    let stderrBuf = '';
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Chrome startup timed out: ${stderrBuf}`)), 15000);
      chrome.errors.on('data', (chunk) => {
        stderrBuf += String(chunk);
        const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      chrome.errors.once('close', () => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited prematurely: ${stderrBuf}`));
      });
    });

    for (let i = 0; i < 40; i++) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) return { wsUrl: target.webSocketDebuggerUrl, close: chrome.remove };
      await sleep(100);
    }
    throw new Error('Could not find Chrome page DevTools target');
  } catch (error) {
    await chrome.remove();
    throw error;
  }
}

/**
 * Starts Chrome on a blank page and wires error capture before the app loads, so an exception
 * during boot is recorded too. `more` are further options for Chrome.
 */
export async function openBrowser(more = []) {
  const launched = await launchChrome(findChromeBin(), 'about:blank', more);
  const cdp = new CdpClient(launched.wsUrl);
  const consoleErrors = [];
  const pageErrors = [];
  const requests = [];

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  // A headless page gains focus on its first mouse event and can lose it again a moment later.
  // Menus close when the window blurs, so the page is told it always has focus.
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });

  cdp.on('Runtime.exceptionThrown', (params) => {
    pageErrors.push(
      params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Uncaught exception'
    );
  });
  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      consoleErrors.push(params.args?.map((a) => a.value ?? a.description).join(' ') || 'console.error');
    }
  });
  cdp.on('Log.entryAdded', (params) => {
    if (params.entry?.level === 'error') {
      consoleErrors.push(`${params.entry.text}${params.entry.url ? ` (${params.entry.url})` : ''}`);
    }
  });
  cdp.on('Network.requestWillBeSent', (params) => {
    const req = params.request;
    if (!req || req.method === 'GET') return;
    let body = null;
    try {
      body = req.postData ? JSON.parse(req.postData) : null;
    } catch {
      body = req.postData ?? null;
    }
    requests.push({ method: req.method, path: new URL(req.url).pathname, body });
  });

  const navigate = async (url) => {
    const loaded = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url });
    await Promise.race([loaded, sleep(5000)]);
  };

  const close = async () => {
    cdp.close();
    await launched.close();
  };

  return { cdp, consoleErrors, pageErrors, requests, navigate, close };
}

// ---------------------------------------------------------------------------
// Synthetic files
// ---------------------------------------------------------------------------

const pad = (n, width = 2) => String(n).padStart(width, '0');

/** The wall-clock parts of an instant in PKT. */
function pktParts(ms) {
  const d = new Date(ms + PKT_OFFSET_MS);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    clock: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
    compact: `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`,
  };
}

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let crc = ~0;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

export function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** A plain bar chart drawn pixel by pixel, so the image card has a real picture to load. */
function buildChartPng(width = 1200, height = 640) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const bars = [0.42, 0.55, 0.48, 0.71, 0.92, 0.6, 0.38];
  const left = 90;
  const right = width - 60;
  const top = 70;
  const bottom = height - 80;
  const slot = (right - left) / bars.length;
  const barWidth = Math.round(slot * 0.56);
  const paint = (offset, [r, g, b]) => {
    raw[offset] = r;
    raw[offset + 1] = g;
    raw[offset + 2] = b;
    raw[offset + 3] = 255;
  };
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      let colour = [254, 254, 254];
      const inPlot = x >= left && x <= right && y >= top && y <= bottom;
      if (inPlot && (bottom - y) % Math.round((bottom - top) / 4) === 0) colour = [232, 234, 240];
      if (y === bottom && x >= left && x <= right) colour = [160, 166, 182];
      if (inPlot) {
        const index = Math.floor((x - left) / slot);
        const barLeft = left + index * slot + (slot - barWidth) / 2;
        const barTop = bottom - (bottom - top) * bars[index];
        if (index < bars.length && x >= barLeft && x <= barLeft + barWidth && y >= barTop && y < bottom) {
          colour = index === 4 ? [238, 96, 24] : [78, 111, 168];
        }
      }
      paint(row + 1 + x * 4, colour);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Stand-in for `t3-history sql`: answers the thread message queries from a JSON file. */
const T3_HISTORY_STANDIN = `
const fs = require('node:fs');
const path = require('node:path');
const query = process.argv[process.argv.length - 1] || '';
const pick = (re) => (re.exec(query) || [])[1];
if (!/FROM orchestration_v2_projection_messages/.test(query)) {
  // Before an answer from Flow goes out the server asks whether its thread is open, which each of them is
  process.stdout.write(/ AS closed,/.test(query) ? '[{"closed":0,"waits":0}]' : '[]');
  process.exit(0);
}
const store = JSON.parse(fs.readFileSync(path.join(__dirname, 'threads.json'), 'utf8'));
const threadId = pick(/thread_id = '([^']+)'/);
const messageId = pick(/message_id = '([^']+)'/);
const before = pick(/created_at < '([^']+)'/);
const limit = Number(pick(/LIMIT (\\d+)/) || 400);
let rows = (store[threadId] || []).slice();
if (messageId) rows = rows.filter((row) => row.message_id === messageId);
if (before) rows = rows.filter((row) => row.created_at < before);
rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
process.stdout.write(JSON.stringify(rows.slice(0, limit).map((row) => ({ ...row, thread_id: threadId, is_truncated: 0 }))));
`;

/** Stand-in for the `t3` CLI: records what the server sends and adds it to the thread. */
const T3_CLI_STANDIN = `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const log = (name, entry) => fs.appendFileSync(path.join(__dirname, name), JSON.stringify(entry) + '\\n');
if (args[0] === 'thread' && args[1] === 'send') {
  const threadId = args[args.length - 2];
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => (text += chunk));
  process.stdin.on('end', () => {
    const file = path.join(__dirname, 'threads.json');
    const store = JSON.parse(fs.readFileSync(file, 'utf8'));
    const messageId = 'msg-sent-' + Date.now().toString(36);
    (store[threadId] = store[threadId] || []).push({
      message_id: messageId,
      role: 'user',
      created_by: 'user',
      created_at: new Date().toISOString(),
      text,
    });
    fs.writeFileSync(file, JSON.stringify(store));
    log('sent.jsonl', { threadId, messageId, text });
    process.stdout.write(JSON.stringify({ messageId }));
  });
} else {
  log('calls.jsonl', { args });
  // T3 answers with a list when it is asked for the machines that it links to.
  process.stdout.write(args[0] === 'environment' ? '[]' : '{}');
}
`;

function writeExecutable(filePath, body) {
  fs.writeFileSync(filePath, `#!${process.execPath}\n${body}`);
  fs.chmodSync(filePath, 0o755);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "19 December 2026" for a YYYY-MM-DD date, the way the vault titles its day files. */
function longDate(date) {
  const [year, month, day] = date.split('-').map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

const whatsappLog = (title, date, lines) =>
  `---\ntitle: "${title} on WhatsApp, ${longDate(date)}"\n---\n# ${title} on WhatsApp\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\`\n`;

const emailNote = (headers, body) =>
  `---\nsource: zoho-mail\ntitle: Team Inbox\n---\n${headers.map((h) => `- ${h}`).join('\n')}\n\n${body}\n`;

/**
 * Writes a small vault: three people waiting on the operator, and every kind of conversation that
 * must not raise the Comms badge.
 */
function writeSyntheticVault(meetingsDir, nowMs) {
  // A file's modification time stands in for when the connector saved it
  const write = (name, content, atMs = nowMs) => {
    const file = path.join(meetingsDir, name);
    fs.writeFileSync(file, content);
    fs.utimesSync(file, new Date(atMs), new Date(atMs));
  };

  const whatsapp = (slug, title, messages) => {
    const byDay = new Map();
    messages.forEach(([agoMs, sender, text], i) => {
      const at = pktParts(nowMs - agoMs);
      const line = `[${at.date} ${at.clock} +05:00] [id ${slug}-${i + 1}] ${sender}: ${text}`;
      byDay.set(at.date, [...(byDay.get(at.date) ?? []), line]);
    });
    const lastAt = nowMs - Math.min(...messages.map(([agoMs]) => agoMs));
    for (const [date, lines] of byDay) write(`${date}-${slug}-whatsapp.md`, whatsappLog(title, date, lines), lastAt);
  };
  const email = (agoMs, box, headers, body) => {
    const at = pktParts(nowMs - agoMs);
    write(`${at.date}-team-zoho-${box}-${at.compact}.md`, emailNote(headers, body), nowMs - agoMs);
  };

  // 1. A client asks a question across two days and nobody has answered: waiting on the operator
  whatsapp('contact-a', 'Contact A', [
    [27 * HOUR, 'Contact A', 'Hi, did the staging build go out?'],
    [27 * HOUR - 4 * MINUTE, 'Operator', 'Yes, it went out at four. Release notes are in the shared doc.'],
    [27 * HOUR - 9 * MINUTE, 'Contact A', 'Great, looking at it now.'],
    [26 * HOUR, 'Operator', 'Tell me if anything looks off and I will fix it before the review.'],
    [52 * MINUTE, 'Contact A', 'Two things from the review. The export button is missing on the invoices page.'],
    [51 * MINUTE, 'Contact A', 'And can we move the launch to Thursday?'],
  ]);

  // 2. The same email thread captured on two days is one conversation, still unanswered
  email(
    25 * HOUR,
    'inbox',
    ['Sender: Partner One <partner.one@client.example>', 'Subject: Launch timeline'],
    'Can we move the launch to Thursday?'
  );
  email(
    3 * HOUR,
    'inbox',
    ['Sender: Partner One <partner.one@client.example>', 'Subject: Re: Launch timeline'],
    'Following up on this. Can we move the launch to Thursday? I need to tell my team today.'
  );

  // 3. A team member asks in the team inbox and waits
  const missiveAt = Math.floor((nowMs - 95 * MINUTE) / 1000);
  const missive = pktParts(nowMs - 90 * MINUTE);
  write(
    `${missive.date}-client-missive-tech-${missive.compact.slice(0, 4)}.md`,
    `---\ntitle: "Client Tech Missive comments through ${longDate(missive.date)}"\n---\n# Client Tech\n\n~~~json\n${JSON.stringify({
      internal_comments: [
        { created_at: missiveAt, body: 'Which branch should I deploy for the demo?', author: { name: 'Teammate One' } },
      ],
    })}\n~~~\n`,
    nowMs - 90 * MINUTE
  );

  // 4. Machines never wait: a tracker notification, a newsletter and a receipt
  email(
    2 * HOUR,
    'inbox',
    ['Sender: Tracker <notifications@tracker.example>', 'Subject: Issue assigned to you'],
    'Issue 42 was assigned to you.'
  );
  email(
    4 * HOUR,
    'inbox',
    ['Sender: Vendor News <hello@vendor.example>', 'Subject: December product news'],
    'Here is what shipped this month.\n\nUnsubscribe from these emails'
  );
  email(
    5 * HOUR,
    'inbox',
    ['Sender: Billing <noreply@billing.example>', 'Subject: Your receipt'],
    'Thanks for your payment. This is an automated message, please do not reply.'
  );

  // 5. A closing acknowledgment after the operator answered: nobody is waiting
  whatsapp('contact-b', 'Contact B', [
    [6 * HOUR, 'Contact B', 'Can you resend the invoice?'],
    [6 * HOUR - 5 * MINUTE, 'Operator', 'Sent it again just now.'],
    [6 * HOUR - 8 * MINUTE, 'Contact B', 'thanks 👍'],
  ]);

  // 6. The operator spoke last: waiting on the other side
  email(
    8 * HOUR,
    'inbox',
    ['Sender: Contact D <contact.d@client.example>', 'Subject: Invoice 42'],
    'Can you resend invoice 42?'
  );
  email(
    7 * HOUR,
    'sent',
    ['Sender: Operator <operator@team.example>', 'To: Contact D <contact.d@client.example>', 'Subject: Re: Invoice 42'],
    'Resent just now.'
  );

  // 7. A call summary is a record, not a request
  const call = pktParts(nowMs - 9 * HOUR);
  write(
    `${call.date}-partner-call-1-transcript.md`,
    '---\nchannel: call-recording\ntitle: Partner Weekly Sync\n---\n# Partner Weekly Sync\n\nSummary of the weekly call with the partner team. Shipping timeline locked for next Tuesday.\n',
    nowMs - 9 * HOUR
  );
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// Only the external reads are simulated. The tracker routes, joins, cache and UI run as shipped.
// Linear and GitHub always answer a connection with its page info, and the readers refuse a page
// without it.
const LAST_PAGE = { hasNextPage: false, endCursor: null };

function trackerFixtures(now) {
  const ago = minutes => new Date(now - minutes * MINUTE).toISOString();
  const issues = [
    ['PAY-42', 'Show the invoice total before payment', 'In Review', '#9061c7', 'Morgan', 2],
    ['PAY-43', 'Keep receipts available offline', 'In Progress', '#dd941c', 'Casey', 1],
    ['PAY-44', 'Support multiple billing addresses', 'Todo', '#8390a6', null, 4],
    ['PAY-45', 'Fix rounding for discounts', 'Done', '#389566', 'Morgan', 3],
  ].map(([identifier, title, name, color, assignee, priority], i) => ({
    id: identifier, title, identifier, priority, url: 'https://linear.example.test/issue/' + identifier,
    project: { id: 'pay', name: 'Payments' }, team: { id: 'core', name: 'Studio Core' },
    assignee: assignee && { name: assignee }, labels: { nodes: [], pageInfo: LAST_PAGE }, updatedAt: ago(12 + i * 29),
    state: { name, color, type: ['started', 'started', 'unstarted', 'completed'][i] },
  }));
  const prs = [
    ['PAY-42 Show invoice total', 'Operator'],
    ['PAY-43 Cache receipt previews', 'Morgan'],
    ['Clean up checkout fixtures', null],
  ].map(([title, name], i) => ({
    title, number: 87 + i, url: 'https://github.com/studio/core/pull/' + (87 + i),
    reviewRequests: { nodes: name ? [{ requestedReviewer: { name } }] : [] },
    reviews: { nodes: [] }, commits: { nodes: [] }, reviewDecision: !name ? 'APPROVED' : 'REVIEW_REQUIRED',
  }));
  return {
    readKey: () => 'fixture',
    runGh: async () => JSON.stringify([{ data: { repository: { pullRequests: { nodes: prs, pageInfo: LAST_PAGE } } } }]),
    request: async url => {
      const path = new URL(url).pathname;
      if (path === '/graphql') return Response.json({ data: { issues: { nodes: issues, pageInfo: LAST_PAGE } } });
      if (path.endsWith('/projects/')) return Response.json({ results: [{ id: 'port', name: 'Portal', identifier: 'WEB' }] });
      if (path.endsWith('/work-items/')) return Response.json({ results: [{
        id: 'controls', sequence_id: 31, name: 'Make date controls keyboard accessible',
        priority: 'medium', updated_at: ago(75), assignees: [{ display_name: 'Casey' }],
        state: { name: 'In Progress', group: 'started', color: '#dd941c' },
        modules: [{ id: 'forms', name: 'Accessibility' }],
      }] });
      throw new Error('Unexpected tracker request');
    },
  };
}

/** Added on demand so the initial queue and counts stay the same. */
export function longAnswerCard(store) {
  const poster = 'Print the blue poster for the front window and keep the green one for the notice board beside the main entrance to the town hall';
  const sketch = 'Use the first sketch for the morning session and the second for the afternoon. Keep both versions on the notice board until the fair ends. Leave enough space at the bottom for opening hours and a small map of the stalls. Put a copy of the final design in the shared folder for the print shop tonight.';
  const item = (itemNumber, ask, labels) => ({
    itemNumber, ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, deadlineAt: null,
    words: labels.map((label, index) => ({ label, says: label, confirm: false, ...(index === 0 && { recommended: true }) })),
  });
  return store.upsertCard({
    fingerprint: 'e2e_long_answers', kind: 'decision', workspace: 'ws-alpha', priority: 'urgent', basePriority: 'urgent', score: 110,
    status: 'open', channel: 'T3 Thread', buriedTurns: 0, appliedRuleIds: [], defaultDeadlinePkt: null, dueAt: null, reversibleDefault: false,
    snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    title: 'Posters for the fair', summary: 'Choose a poster and a print run.', body: 'The print shop has room for two designs.',
    items: [
      item(1, 'Which colour?', ['Blue', 'Green']),
      item(2, 'Where should we put the posters?', ['In the hall', poster]),
      item(3, 'Which instructions should the printer follow?', [poster, sketch, poster.replace('blue', 'pink'), sketch.replace('first', 'third')]),
      item(4, 'Which file name?', ['Poster', 'W'.repeat(60)]),
    ],
    recommendedDefault: null, threadId: 'thread-e2e-posters', threadTitle: 'Posters for the fair', sender: 'Print shop', sourceRef: null,
    threadLink: 't3-thread://v2/env-e2e/thread-e2e-posters', askCreatedAt: new Date().toISOString(), askMessageId: 'msg-posters', metadata: {},
  }).card;
}

export const FIXTURE = {
  workspaces: [
    {
      id: 'ws-alpha',
      label: 'Alpha',
      threadTitlePatterns: [],
      commsFilePatterns: ['contact-a', 'contact-b', 'partner[-. ]one'],
      trackerSources: ['linear'],
    },
    { id: 'ws-beta', label: 'Beta', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [] },
  ],
  /** Conversations where a person waits on the operator. The Comms badge counts exactly these. */
  waitingContacts: ['Contact A', 'Partner One', 'Teammate One'],
  openCardCount: 5,
  cutoverAskId: 'msg-rel-ask',
  /** A draft with an open card in Needs you: Comms lists it under All, marked as handled there. */
  cardDraftId: 'draft_e2e_partner',
  /** A draft with no card: the one row of the Comms Drafts tab. */
  looseDraftId: 'draft_e2e_contact_c',
  looseDraftThreadId: 'thread-e2e-5',
};

function threadRows(nowMs, mediaPath) {
  const at = (agoMs) => new Date(nowMs - agoMs).toISOString();
  const agent = (id, agoMs, text) => ({ message_id: id, role: 'assistant', created_by: 'agent', created_at: at(agoMs), text });
  const operator = (id, agoMs, text) => ({ message_id: id, role: 'user', created_by: 'user', created_at: at(agoMs), text });

  const cutoverAsk = [
    'The cutover is ready for tonight. Rehearsal on staging:',
    '',
    '| Step | Time | Result |',
    '| --- | ---: | --- |',
    '| Schema migration | 3m 12s | Passed |',
    '| Backfill | 11m 40s | Passed |',
    '| Read replica sync | 2m 05s | Passed |',
    '',
    'What is left before the window opens:',
    '',
    '3. Approve the rollback plan',
    '4. Run `pnpm migrate` on production',
    '',
    'NEEDS YOU',
    'Needs operator:',
    '1. Approve `prod-db-cutover` before 18:00 PKT',
    '2. Pick the maintenance banner wording',
    '3. Keep the old replica after the cutover?',
    '4. Who is on call during the window?',
    'Default:',
    '1. Run the production cutover at 22:00 PKT',
    '2. Show "Scheduled maintenance, back by 22:30 PKT"',
    '3. Keep it for 7 days, then review retention',
  ].join('\n');

  const reportAsk = [
    'The weekly numbers are ready. Signups by plan:',
    '',
    '| Plan | Signups | Paid | Conversion |',
    '| --- | ---: | ---: | ---: |',
    '| Starter | 412 | 96 | 23.3% |',
    '| Team | 187 | 71 | 38.0% |',
    '| Scale | 44 | 22 | 50.0% |',
    '',
    'Daily export:',
    '',
    '```csv',
    'day,signups,paid,refunds',
    'Mon,88,24,1',
    'Tue,97,29,0',
    'Wed,91,26,2',
    'Thu,118,37,1',
    'Fri,141,44,0',
    'Sat,62,17,0',
    'Sun,46,12,1',
    '```',
    '',
    `Chart of the week: ${mediaPath}`,
    '',
    'The summary block I would publish:',
    '',
    '```html',
    '<!doctype html>',
    '<html>',
    '  <body style="font-family: system-ui, sans-serif; margin: 24px; color: #12182a">',
    '    <h1 style="font-size: 20px; margin: 0 0 8px">Weekly report</h1>',
    '    <p style="margin: 0 0 12px">643 signups, 189 paid. Friday was the best day.</p>',
    '    <table style="border-collapse: collapse; font-size: 14px">',
    '      <tr><td style="padding: 4px 16px 4px 0">Starter</td><td>412</td></tr>',
    '      <tr><td style="padding: 4px 16px 4px 0">Team</td><td>187</td></tr>',
    '      <tr><td style="padding: 4px 16px 4px 0">Scale</td><td>44</td></tr>',
    '    </table>',
    '  </body>',
    '</html>',
    '```',
    '',
    'NEEDS YOU',
    'Needs operator: Save the weekly report to the shared folder?',
    'Default: Save it to the shared folder at 17:00 PKT.',
  ].join('\n');

  const draftAsk = [
    'Partner One asked to confirm the Thursday call. Here is the message for you to send.',
    '',
    '**Draft for Partner One, WhatsApp**',
    'Hi Partner One, confirming Thursday at 15:00. I will share the agenda the day before.',
    '',
    'NEEDS YOU',
    'Needs operator: Send the confirmation to Partner One on WhatsApp.',
    'Default: none, I wait for you.',
  ].join('\n');

  return {
    rows: {
      'thread-e2e-1': [
        operator('msg-rel-1', 26 * HOUR, 'Plan tonight\'s database cutover and tell me what you need from me.'),
        agent('msg-rel-2', 26 * HOUR - 3 * MINUTE, 'Plan drafted. I will rehearse the migration on staging first and report back before I touch production.'),
        operator('msg-rel-3', 3 * HOUR, 'Use the blue-green path, not the in-place upgrade.'),
        agent('msg-rel-4', 3 * HOUR - 4 * MINUTE, 'Switched to blue-green. The rehearsal is running on staging now.'),
        agent(FIXTURE.cutoverAskId, 18 * MINUTE, cutoverAsk),
      ],
      'thread-e2e-2': [
        operator('msg-cli-1', 70 * MINUTE, 'Draft a confirmation for Thursday\'s call with Partner One.'),
        agent('msg-cli-ask', 64 * MINUTE, draftAsk),
      ],
      'thread-e2e-4': [
        operator('msg-rep-1', 25 * HOUR, 'Send me the weekly numbers every Friday, with the raw export.'),
        agent('msg-rep-2', 25 * HOUR - 2 * MINUTE, 'Will do. The first report lands this Friday.'),
        agent('msg-rep-ask', 34 * MINUTE, reportAsk),
      ],
      'thread-e2e-deploy': [
        agent(
          'msg-dep-ask',
          95 * MINUTE,
          'The package registry sign-in expired during the nightly build. I cannot publish until it is renewed.\n\nNEEDS YOU\nNeeds operator: Sign in to the package registry again.\nDefault: none, I wait for you.'
        ),
      ],
      'thread-e2e-docs': [
        agent(
          'msg-doc-ask',
          2 * HOUR,
          'Please confirm the section layout for the docs refresh.\n\nNEEDS YOU\nNeeds operator: Confirm section layout when convenient.\nDefault: Keep current layout.'
        ),
      ],
      // More than a screen of a phone, so what stands at its end is out of sight from its beginning.
      'thread-e2e-banner': Array.from({ length: 24 }, (_, i) => agent(`msg-ban-${i + 1}`, (40 - i) * MINUTE, `Sketch ${i + 1} of the banner is ready.`)),
      'thread-e2e-packages': Array.from({ length: 24 }, (_, i) => agent(`msg-pac-${i + 1}`, (40 - i) * MINUTE, `Part ${i + 1} of the nightly build is done.`)),
    },
    cutoverAsk,
    reportAsk,
    draftAsk,
  };
}

function seedCards(store, nowMs, threads) {
  const iso = (agoMs) => new Date(nowMs - agoMs).toISOString();
  const inIso = (aheadMs) => new Date(nowMs + aheadMs).toISOString();
  const localNow = new Date(nowMs);
  const localToday = `${localNow.getFullYear()}-${String(localNow.getMonth() + 1).padStart(2, '0')}-${String(localNow.getDate()).padStart(2, '0')}`;
  const localEndOfToday = new Date(
    localNow.getFullYear(),
    localNow.getMonth(),
    localNow.getDate(),
    23,
    59,
    59,
    0
  ).toISOString();
  const base = {
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    dueAt: null,
    reversibleDefault: false,
    items: [],
    threadId: null,
    threadTitle: null,
    threadLink: null,
    channel: 'T3 Thread',
    buriedTurns: 0,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: {},
  };
  const thread = (id, title) => ({
    threadId: id,
    threadTitle: title,
    threadLink: `t3-thread://v2/env-e2e/${id}`,
    sourceRef: `t3:${id}`,
    sender: title,
  });

  // Urgent, four decisions of different kinds
  store.upsertCard({
    ...base,
    ...thread('thread-e2e-1', 'Release Thread'),
    fingerprint: 'e2e_open_urgent',
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'urgent',
    basePriority: 'urgent',
    score: 110,
    status: 'open',
    title: 'Release Thread: Approve database cutover',
    summary: 'Approve `prod-db-cutover` before 18:00 PKT',
    body: threads.cutoverAsk,
    recommendedDefault: 'Run the production cutover at 22:00 PKT',
    defaultDeadlinePkt: '18:00 PKT',
    dueAt: iso(30 * MINUTE),
    askMessageId: FIXTURE.cutoverAskId,
    askCreatedAt: iso(18 * MINUTE),
    items: [
      {
        itemNumber: 1,
        ask: 'Approve `prod-db-cutover` before 18:00 PKT',
        context: 'The rehearsal passed on staging. Production takes about 17 minutes.',
        defaultAction: 'Run the production cutover at 22:00 PKT',
        hasDefault: true,
        reversible: false,
        deadlinePkt: '18:00 PKT',
        deadlineAt: iso(30 * MINUTE),
      },
      {
        itemNumber: 2,
        ask: 'Pick the maintenance banner wording',
        defaultAction: 'Show "Scheduled maintenance, back by 22:30 PKT"',
        hasDefault: true,
        reversible: true,
        deadlinePkt: '18:00 PKT',
        deadlineAt: iso(30 * MINUTE),
      },
      {
        itemNumber: 3,
        ask: 'Keep the old replica after the cutover?',
        defaultAction: 'Keep it for 7 days, then review retention',
        hasDefault: true,
        reversible: true,
        deadlinePkt: '18:00 PKT',
        deadlineAt: iso(30 * MINUTE),
      },
      {
        itemNumber: 4,
        ask: 'Who is on call during the window?',
        defaultAction: '',
        hasDefault: false,
        reversible: false,
        deadlinePkt: '18:00 PKT',
        deadlineAt: iso(30 * MINUTE),
      },
    ],
    metadata: { activeProvider: 'claude-slot-a', activeModel: 'claude-opus-5-5', lane: 'max' },
  });

  // A message to a person: the app only ever copies it
  store.upsertCard({
    ...base,
    ...thread('thread-e2e-2', 'Client Thread'),
    fingerprint: 'e2e_open_draft',
    kind: 'outbound_draft',
    workspace: 'ws-beta',
    priority: 'high',
    basePriority: 'high',
    score: 85,
    status: 'open',
    title: 'Client Thread: Confirm Thursday call',
    summary: 'Send draft confirmation to Partner One',
    body: threads.draftAsk,
    defaultDeadlinePkt: localToday,
    dueAt: localEndOfToday,
    askMessageId: 'msg-cli-ask',
    askCreatedAt: iso(64 * MINUTE),
    items: [
      {
        ask: 'Send draft confirmation to Partner One',
        defaultAction: '',
        hasDefault: false,
        reversible: false,
        deadlinePkt: localToday,
        deadlineAt: localEndOfToday,
      },
    ],
    metadata: {
      draftBody: 'Hi Partner One, confirming Thursday at 15:00. I will share the agenda the day before.',
      draftContact: 'Partner One',
      draftChannel: 'WhatsApp',
    },
  });

  // Tables, a CSV export, an image and an HTML block in one ask
  store.upsertCard({
    ...base,
    ...thread('thread-e2e-4', 'Reporting Thread'),
    fingerprint: 'e2e_open_artifacts',
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'normal',
    basePriority: 'normal',
    score: 55,
    status: 'open',
    title: 'Reporting Thread: Weekly report',
    summary: 'Save the weekly report to the shared folder?',
    body: threads.reportAsk,
    recommendedDefault: 'Save it to the shared folder at 17:00 PKT',
    reversibleDefault: true,
    askMessageId: 'msg-rep-ask',
    askCreatedAt: iso(34 * MINUTE),
    items: [
      {
        ask: 'Save the weekly report to the shared folder?',
        defaultAction: 'Save it to the shared folder at 17:00 PKT',
        hasDefault: true,
        reversible: true,
        deadlinePkt: null,
        deadlineAt: null,
      },
    ],
  });

  // A grant only the operator can make
  store.upsertCard({
    ...base,
    ...thread('thread-e2e-deploy', 'Deploy Thread'),
    fingerprint: 'e2e_open_grant',
    kind: 'auth_grant',
    workspace: 'ws-alpha',
    priority: 'normal',
    basePriority: 'normal',
    score: 45,
    status: 'open',
    title: 'Deploy Thread: Registry sign-in expired',
    summary: 'Sign in to the package registry again',
    body: 'The package registry sign-in expired during the nightly build. I cannot publish until it is renewed.\n\nNEEDS YOU\nNeeds operator: Sign in to the package registry again.\nDefault: none, I wait for you.',
    askMessageId: 'msg-dep-ask',
    askCreatedAt: iso(95 * MINUTE),
    items: [
      {
        ask: 'Sign in to the package registry again',
        defaultAction: '',
        hasDefault: false,
        defaultNote: 'none, I wait for you',
        reversible: false,
        deadlinePkt: null,
        deadlineAt: null,
      },
    ],
  });

  // Low stakes, one reversible default
  store.upsertCard({
    ...base,
    ...thread('thread-e2e-docs', 'Docs Thread'),
    fingerprint: 'e2e_open_waiting',
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'low',
    basePriority: 'low',
    score: 30,
    status: 'open',
    title: 'Docs Thread: Review architecture notes',
    summary: 'Confirm section layout when convenient',
    body: 'Please confirm the section layout for the docs refresh.\n\nNEEDS YOU\nNeeds operator: Confirm section layout when convenient.\nDefault: Keep current layout.',
    recommendedDefault: 'Keep current layout',
    reversibleDefault: true,
    askMessageId: 'msg-doc-ask',
    askCreatedAt: iso(2 * HOUR),
    items: [
      {
        ask: 'Confirm section layout when convenient',
        defaultAction: 'Keep current layout',
        hasDefault: true,
        reversible: true,
        deadlinePkt: null,
        deadlineAt: null,
      },
    ],
  });

  store.upsertCard({
    ...base,
    fingerprint: 'e2e_snoozed_card',
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'normal',
    basePriority: 'normal',
    score: 50,
    status: 'snoozed',
    title: 'Snoozed Followup',
    summary: 'Revisit benchmark threshold tomorrow',
    body: 'Snoozed benchmark item.',
    sourceRef: 't3:snoozed',
    sender: 'Benchmarks',
    askCreatedAt: iso(30 * MINUTE),
    snoozedUntil: inIso(24 * HOUR),
  });

  store.upsertCard({
    ...base,
    fingerprint: 'e2e_closed_card',
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'normal',
    basePriority: 'normal',
    score: 20,
    status: 'done',
    title: 'Closed Followup',
    summary: 'Completed staging verification',
    body: 'Staging check already verified.',
    sourceRef: 't3:closed',
    sender: 'Staging',
    askCreatedAt: iso(2 * HOUR),
    resolvedAt: iso(10 * MINUTE),
    resolutionNote: 'verified',
  });
}

function seedEverythingElse(store, nowMs) {
  const nowIso = new Date(nowMs).toISOString();
  const thread = (id) => ({ threadId: id, threadLink: `t3-thread://v2/env-e2e/${id}` });
  const stream = {
    activeProvider: 'claude-slot-b',
    activeModel: 'claude-opus-5-5',
    lane: 'min',
    blockedOnMeCount: 0,
    waitingOnOthersCount: 0,
    runningWorkersCount: 0,
    itemCount: 12,
    compactionRisk: false,
    openPrs: [],
    blockedOnMeSummary: [],
    waitingOnOthersSummary: [],
    runningSummary: [],
    lastActivityAt: nowIso,
  };

  store.replaceWorkstreams([
    {
      ...stream,
      ...thread('thread-e2e-1'),
      id: 'ws_thread-e2e-1',
      workspace: 'ws-alpha',
      title: 'Release Thread',
      status: 'needs_you',
      activeProvider: 'claude-slot-a',
      lane: 'max',
      blockedOnMeCount: 1,
      waitingOnOthersCount: 1,
      itemCount: 42,
      openPrs: [
        {
          repository: 'org/service-api',
          number: 42,
          url: 'https://github.com/org/service-api/pull/42',
          state: 'open',
          waitingOn: 'Changes requested',
          title: 'feat: retry backoff',
          isDraft: false,
          checksState: 'failing',
          reviewDecision: 'changes-requested',
          additions: 12,
          deletions: 3,
        },
      ],
      blockedOnMeSummary: ['Approve prod-db-cutover before 18:00 PKT'],
      waitingOnOthersSummary: ['org/service-api#42 (Changes requested)'],
    },
    {
      ...stream,
      ...thread('thread-e2e-4'),
      id: 'ws_thread-e2e-4',
      workspace: 'ws-alpha',
      title: 'Reporting Thread',
      status: 'running',
      hasActiveRun: true,
      runningWorkersCount: 2,
      itemCount: 18,
      runningSummary: ['Building the weekly export', 'Checking the conversion numbers'],
      lastActivityAt: new Date(nowMs - 6 * MINUTE).toISOString(),
    },
    {
      ...stream,
      ...thread('thread-e2e-5'),
      id: 'ws_thread-e2e-5',
      workspace: 'ws-beta',
      title: 'Portal Thread',
      status: 'waiting_others',
      waitingOnOthersCount: 1,
      itemCount: 27,
      openPrs: [
        {
          repository: 'org/portal-web',
          number: 7,
          url: 'https://github.com/org/portal-web/pull/7',
          state: 'open',
          waitingOn: 'Review requested',
          title: 'fix: invoice export button',
          isDraft: false,
          checksState: 'passing',
          reviewDecision: 'review-required',
          additions: 48,
          deletions: 9,
        },
      ],
      waitingOnOthersSummary: ['org/portal-web#7 (Review requested)'],
      lastActivityAt: new Date(nowMs - 48 * MINUTE).toISOString(),
    },
    {
      ...stream,
      ...thread('thread-e2e-6'),
      id: 'ws_thread-e2e-6',
      workspace: 'ws-beta',
      title: 'Docs Thread',
      status: 'idle',
      itemCount: 9,
      lastActivityAt: new Date(nowMs - 5 * HOUR).toISOString(),
    },
  ]);

  store.replaceProjects([
    { id: 'proj-alpha-1', title: 'Alpha Service', workspace: 'ws-alpha', defaultProvider: 'claude-slot-b', defaultModel: 'claude-opus-5-5' },
    { id: 'proj-beta-2', title: 'Beta Portal', workspace: 'ws-beta', defaultProvider: 'claude-slot-b', defaultModel: 'claude-sonnet-5-5' },
  ]);

  store.replaceSubscriptions([
    {
      id: 'sub_slot_a',
      name: 'slot-a',
      provider: 'claude',
      providerId: 'claude-slot-a',
      state: 'limited',
      canServe: false,
      fiveHourPct: 100,
      sevenDayPct: 100,
      fiveHourResetsAt: new Date(nowMs + HOUR).toISOString(),
      sevenDayResetsAt: new Date(nowMs + 48 * HOUR).toISOString(),
      runs24h: 12,
      failedRuns24h: 1,
      routingOrder: 1,
      isLastResort: false,
      updatedAt: nowIso,
    },
    {
      id: 'sub_slot_b',
      name: 'slot-b',
      provider: 'claude',
      providerId: 'claude-slot-b',
      state: 'can_serve',
      canServe: true,
      fiveHourPct: 15,
      sevenDayPct: 24,
      fiveHourResetsAt: null,
      sevenDayResetsAt: null,
      runs24h: 6,
      failedRuns24h: 0,
      routingOrder: 2,
      isLastResort: false,
      updatedAt: nowIso,
    },
  ]);

  // A draft the agent wrote for a person. Its card is open in Needs you, so Comms keeps it out
  // of Drafts and marks it there. It never counts as someone waiting.
  store.upsertCommsItem({
    id: 'draft_e2e_partner',
    workspace: 'ws-beta',
    channel: 'WhatsApp',
    direction: 'outbound_draft',
    state: 'pending_review',
    contact: 'Partner One',
    subject: 'Draft reply for Partner One',
    preview: 'Hi Partner One, confirming Thursday at 15:00.',
    fullText: 'Hi Partner One, confirming Thursday at 15:00. I will share the agenda the day before.',
    sourceFile: null,
    threadId: 'thread-e2e-2',
    threadLink: 't3-thread://v2/env-e2e/thread-e2e-2',
    createdAt: new Date(nowMs - 64 * MINUTE).toISOString(),
    updatedAt: new Date(nowMs - 64 * MINUTE).toISOString(),
  });
  // A draft with no card of its own: the Drafts tab lists it until the operator confirms it
  store.upsertCommsItem({
    id: 'draft_e2e_contact_c',
    workspace: 'ws-beta',
    channel: 'Email',
    direction: 'outbound_draft',
    state: 'pending_review',
    contact: 'Contact C',
    subject: 'Draft reply for Contact C',
    preview: 'Hi Contact C, the invoice export is fixed.',
    fullText: 'Hi Contact C, the invoice export is fixed. You can download last month again from the billing page.',
    sourceFile: null,
    threadId: 'thread-e2e-5',
    threadLink: 't3-thread://v2/env-e2e/thread-e2e-5',
    createdAt: new Date(nowMs - 95 * MINUTE).toISOString(),
    updatedAt: new Date(nowMs - 95 * MINUTE).toISOString(),
  });
  // An archived conversation never counts, whatever it held
  store.upsertCommsItem({
    id: 'comm_e2e_archived',
    workspace: 'ws-alpha',
    channel: 'Email',
    direction: 'inbound',
    state: 'archived',
    contact: 'Contact E',
    subject: 'Old quote',
    preview: 'Contact E: Is the old quote still valid?',
    fullText: 'Is the old quote still valid?',
    sourceFile: null,
    threadId: null,
    threadLink: null,
    createdAt: new Date(nowMs - 72 * HOUR).toISOString(),
    updatedAt: new Date(nowMs - 72 * HOUR).toISOString(),
  });

  store.replaceTrackerItems('linear', [
    {
      id: 'linear:ENG-101',
      source: 'linear',
      workspace: 'ws-alpha',
      issueKey: 'ENG-101',
      title: 'Fix payment webhook retry',
      stateName: 'In Progress',
      stateGroup: 'started',
      priority: 'urgent',
      assigneeName: 'Operator',
      ownerBucket: 'me',
      dueDate: '2026-12-10',
      isOverdue: true,
      isDueToday: false,
      url: 'https://linear.app/team/issue/ENG-101',
      projectName: 'Core API',
      updatedAt: nowIso,
    },
    {
      id: 'linear:ENG-102',
      source: 'linear',
      workspace: 'ws-beta',
      issueKey: 'ENG-102',
      title: 'Document onboarding checklist',
      stateName: 'Todo',
      stateGroup: 'unstarted',
      priority: 'normal',
      assigneeName: 'Operator',
      ownerBucket: 'me',
      dueDate: '2026-12-25',
      isOverdue: false,
      isDueToday: false,
      url: 'https://linear.app/team/issue/ENG-102',
      projectName: 'Docs',
      updatedAt: nowIso,
    },
  ]);

  store.replaceHealthChecks([
    {
      id: 'vault-connector:email',
      category: 'connector',
      name: 'Email Connector',
      state: 'ok',
      summary: 'Synced 2m ago',
      detail: null,
      repairHint: null,
      lastCheckedAt: nowIso,
      lastSuccessAt: nowIso,
    },
    {
      id: 'vault-connector:whatsapp',
      category: 'connector',
      name: 'WhatsApp Connector',
      state: 'ok',
      summary: 'Synced 4m ago',
      detail: null,
      repairHint: null,
      lastCheckedAt: nowIso,
      lastSuccessAt: nowIso,
    },
    {
      id: 'host:local-resources',
      category: 'host',
      name: 'Studio',
      state: 'ok',
      summary: '14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free.',
      detail: null,
      repairHint: null,
      lastCheckedAt: nowIso,
      lastSuccessAt: nowIso,
    },
  ]);

  store.recordAudit({
    action: 'start_workstream',
    targetType: 'thread',
    targetId: 'thread-e2e-1',
    summary: 'Started workstream in Alpha Service',
    detail: 'Synthetic E2E audit entry',
  });
}

/**
 * Boots the built server against synthetic data and returns handles to it. Call `stop()` when done. It
 * runs inside this script, so a script that is killed takes it along, and its folder goes too.
 */
/** `options.createApp` adds settings to the server, such as a WhatsApp fixture for screenshots. */
export async function bootSyntheticApp(options = {}) {
  const distIndex = path.join(REPO_ROOT, 'server', 'dist', 'index.js');
  const distComms = path.join(REPO_ROOT, 'server', 'dist', 'collectors', 'comms.js');
  const webIndex = path.join(REPO_ROOT, 'web', 'dist', 'index.html');
  assert.ok(fs.existsSync(distIndex), 'Build the server first: run `pnpm build`');
  assert.ok(fs.existsSync(webIndex), 'Build the web app first: run `pnpm build`');

  const { dir: tmpRoot, remove } = tempFolder('ci-e2e-');
  const dirs = {
    vault: path.join(tmpRoot, 'vault'),
    meetings: path.join(tmpRoot, 'vault', 'meetings'),
    uploads: path.join(tmpRoot, 'uploads'),
    media: path.join(tmpRoot, 'media'),
    bin: path.join(tmpRoot, 'bin'),
    wattson: path.join(tmpRoot, 'wattson'),
    // A T3 folder of its own, so the run never reads the T3 installed on this machine.
    t3: path.join(tmpRoot, 't3', 'userdata'),
  };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });

  const nowMs = Date.now();
  const chartPath = path.join(dirs.media, 'weekly-signups.png');
  fs.writeFileSync(chartPath, buildChartPng());
  const threads = threadRows(nowMs, chartPath);
  fs.writeFileSync(path.join(dirs.bin, 'threads.json'), JSON.stringify(threads.rows));
  writeExecutable(path.join(dirs.bin, 't3-history'), T3_HISTORY_STANDIN);
  // T3's own file, which has to be there for its history to count as read. The stand-in answers for it.
  fs.writeFileSync(path.join(dirs.t3, 'statev2.sqlite'), '');
  writeExecutable(path.join(dirs.bin, 't3'), T3_CLI_STANDIN);
  writeSyntheticVault(dirs.meetings, nowMs);

  // Keep the operator's own runtime config out of the run
  process.env.COMMAND_INBOX_CONFIG = path.join(tmpRoot, 'no-config.json');
  delete process.env.COMMAND_INBOX_API_TOKEN;
  delete process.env.COMMAND_INBOX_TAILSCALE_URL;

  const port = await findFreePort();
  const config = {
    port,
    host: '127.0.0.1',
    tailscaleUrl: `http://127.0.0.1:${port}`,
    apiToken: null,
    t3EnvironmentId: 'env-e2e',
    t3DataDir: dirs.t3,
    t3HistoryBin: path.join(dirs.bin, 't3-history'),
    t3CliBin: path.join(dirs.bin, 't3'),
    t3WatchEntry: path.join(tmpRoot, 'no-watch.js'),
    wattsonDir: dirs.wattson,
    vaultDir: dirs.vault,
    linearEnvFile: path.join(tmpRoot, 'no-linear.env'),
    planeEnvFile: path.join(tmpRoot, 'no-plane.env'),
    planeBaseUrl: 'https://plane.example.test',
    planeWorkspaceSlug: 'studio',
    operatorNames: ['Operator'],
    operatorEmail: 'operator@team.example',
    excludeThreadTitlePatterns: [],
    prReviewerRules: [],
    mediaRoots: [dirs.media],
    ...(options.flowFile && { flowFile: options.flowFile }),
    workspaces: [
      { ...FIXTURE.workspaces[0], githubRepos: ['studio/core'] },
      { ...FIXTURE.workspaces[1], trackerSources: ['plane'] },
    ],
  };

  // T3 writes its ID there when it is opened first. Without it this would be a computer that has no T3.
  fs.writeFileSync(path.join(dirs.t3, 'environment-id'), config.t3EnvironmentId);

  const { createApp } = await import(pathToFileURL(distIndex).href);
  const { collectVaultComms } = await import(pathToFileURL(distComms).href);
  const { app, store, sync, environments } = await createApp({
    dbPath: ':memory:',
    uploadsDir: dirs.uploads,
    trackerDeps: trackerFixtures(nowMs),
    disableTimer: true,
    configOverride: config,
    // The fixture seeds after startup, so the empty database would otherwise open onboarding.
    onboardingAutoStart: false,
    // The scan for tools never reads this host's GitHub CLI, its agent app settings or its name.
    connectors: {
      setup: {
        ghSignIn: async () => ({ installed: true, login: 'operator' }),
        readAgentFiles: () => [
          { agent: 'Claude Code', state: 'found', servers: [{ name: 'linear', host: 'mcp.linear.app', hints: [] }] },
          { agent: 'Codex', state: 'missing', servers: [] },
        ],
        computer: () => ({ name: 'Studio', mac: false }),
      },
    },
    ...(options.createApp ?? {}),
  });

  seedCards(store, nowMs, threads);
  seedEverythingElse(store, nowMs);
  // It never reads its sources, so what it holds counts as read when it was made. The stand-in for T3's history knows
  // no list of threads, so a look at them after an answer would take what the fixture made for gone.
  sync.lastSyncedAt = new Date(nowMs).toISOString();
  sync.weighAgain = () => undefined;
  const vault = collectVaultComms({ ...config, metaThreadTitlePatterns: [], linearEnvVar: 'LINEAR_API_KEY' });
  assert.equal(vault.scannedOk, true, 'The synthetic vault should scan cleanly');
  for (const item of vault.items) store.upsertCommsItem(item);

  const address = await app.listen({ port, host: '127.0.0.1' });
  const baseUrl = address.startsWith('http') ? address : `http://${address}`;

  const readLines = (name) => {
    const file = path.join(dirs.bin, name);
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };

  return {
    app,
    store,
    sync,
    environments,
    baseUrl,
    tmpRoot,
    chartPath,
    vaultItems: vault.items,
    /** Messages the server handed to the T3 stand-in, oldest first. */
    sentMessages: () => readLines('sent.jsonl'),
    async stop() {
      await app.close();
      await waitForStandIns(tmpRoot);
      await remove();
    },
  };
}

/** Plans for tidying, with the share of the week used. */
const PLANS = [
  { instanceId: 'studio', driver: 'claudeAgent', displayName: 'Studio Max', used: 28, model: ['small-haiku', 'Claude Haiku'] },
  { instanceId: 'dana', driver: 'codex', displayName: 'Dana Plus', used: 62, model: ['small-mini', 'GPT Mini'] },
];

/** Lets the made-up T3 answer with those plans, as once this device is connected. */
export function connectPlans(synthetic) {
  // A plan is offered only when its program is there. This one is never asked anything, and answers nothing.
  const binaryPath = path.join(synthetic.tmpRoot, 'bin', 'agent');
  writeExecutable(binaryPath, 'process.exit(1);\n');
  fs.writeFileSync(path.join(synthetic.tmpRoot, 't3', 'userdata', 'settings.json'), JSON.stringify({
    providerInstances: Object.fromEntries(PLANS.map(({ instanceId, driver, displayName }) =>
      [instanceId, { driver, displayName, config: { homePath: `~/.${instanceId}`, binaryPath } }])),
  }));
  const levels = ['low', 'medium', 'high'].map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1) }));
  synthetic.environments.localProviderLimits = async () => PLANS.map(({ instanceId, driver, displayName, used, model: [id, label] }) => ({
    instanceId, driver, displayName, installed: true, enabled: true, status: 'ready', auth: 'authenticated',
    models: [{ id, label, options: [{ id: 'effort', label: 'Effort', options: levels }] }],
    limits: { windows: [{ kind: 'weekly', label: 'Week', usedPercent: used, resetsAt: null }], needsUsageAccess: false, unavailable: null },
  }));
}

/**
 * Waits until no stand-in command started from `root` is still running.
 *
 * A request the browser dropped on its way out can leave the server with a history read it has
 * just started. Removing the folder under that command makes it fail and print a stack trace
 * after the run has already passed.
 */
async function waitForStandIns(root, timeoutMs = 3000) {
  const running = () => {
    let entries;
    try {
      entries = fs.readdirSync('/proc');
    } catch {
      return null; // no /proc on this system
    }
    return entries.some((entry) => {
      if (!/^\d+$/.test(entry) || Number(entry) === process.pid) return false;
      try {
        return fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').includes(`${root}/`);
      } catch {
        return false; // it ended between the listing and the read
      }
    });
  };

  const deadline = Date.now() + timeoutMs;
  let quietPolls = 0;
  while (Date.now() < deadline) {
    const state = running();
    if (state === null) {
      await sleep(300);
      return;
    }
    // One command can follow another, so the folder goes only after a few quiet polls in a row
    quietPolls = state ? 0 : quietPolls + 1;
    if (quietPolls >= 4) return;
    await sleep(50);
  }
}
