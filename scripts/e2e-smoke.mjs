#!/usr/bin/env node
/**
 * Zero-dependency headless Chrome CDP UI smoke test for Command Inbox.
 * Boots an isolated in-memory server on a random loopback port seeded with synthetic fixtures,
 * then drives Chrome headless over CDP to verify desktop and mobile UI flows with zero console/page errors.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function findFreePort() {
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function findChromeBin() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('Headless Chrome/Chromium binary not found. Set CHROME_BIN to run UI smoke tests.');
}

class CdpClient {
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
      }, 15000);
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
        // Ignore transient execution context resets during page navigation
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    const bodyText = await this.evalJs(`(document.body?.innerText || '').slice(0, 400)`);
    throw new Error(`Timed out waiting for: ${label}\nPage text: ${bodyText}`);
  }

  async clickButtonByText(text) {
    const clicked = await this.evalJs(`(() => {
      const needle = ${JSON.stringify(text.toLowerCase())};
      const btns = Array.from(document.querySelectorAll('button, [role="tab"]'));
      const visible = btns.filter((b) => b.offsetParent !== null);
      const pool = visible.length > 0 ? visible : btns;
      const found = pool.find((b) => (b.textContent || '').trim().toLowerCase().includes(needle));
      if (!found) return false;
      found.click();
      return true;
    })()`);
    assert.equal(clicked, true, `Expected clickable button containing "${text}"`);
  }

  async clickAriaLabel(label) {
    const clicked = await this.evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    assert.equal(clicked, true, `Expected clickable element with aria-label="${label}"`);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function launchChrome(chromeBin, userDataDir, url) {
  const proc = spawn(
    chromeBin,
    [
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--disable-extensions',
      '--no-proxy-server',
      '--password-store=basic',
      '--use-mock-keychain',
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,900',
      url,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  let stderrBuf = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome startup timed out: ${stderrBuf}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderrBuf += String(chunk);
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (${code}): ${stderrBuf}`));
    });
  });

  // Wait for page target to appear
  let target = null;
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (target) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!target) throw new Error('Could not find Chrome page DevTools target');
  return { proc, wsUrl: target.webSocketDebuggerUrl };
}

function seedSyntheticFixtures(store) {
  const nowIso = new Date().toISOString();

  store.upsertCard({
    fingerprint: 'e2e_open_urgent_buried',
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'urgent',
    basePriority: 'urgent',
    score: 110,
    status: 'open',
    title: 'Release Thread: Approve database cutover',
    summary: 'Approve `prod-db-cutover` before 18:00 PKT',
    body: 'Migration steps:\n\n3. Approve the rollback plan\n4. Run `pnpm migrate` on staging\n\nNEEDS YOU\nNeeds operator: Approve `prod-db-cutover` before 18:00 PKT\nDefault: hold until approved',
    recommendedDefault: 'hold until approved',
    defaultDeadlinePkt: '18:00 PKT',
    reversibleDefault: false,
    items: [
      {
        ask: 'Approve `prod-db-cutover` before 18:00 PKT',
        defaultAction: 'hold until approved',
        reversible: false,
        deadlinePkt: '18:00 PKT',
      },
    ],
    threadId: 'thread-e2e-1',
    threadTitle: 'Release Thread',
    threadLink: 't3-thread://v2/env-e2e/thread-e2e-1',
    sourceRef: 't3:thread-e2e-1',
    sender: 'Release Thread',
    channel: 'T3 Thread',
    buriedTurns: 2,
    askCreatedAt: nowIso,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: { activeProvider: 'claude-slot-a', activeModel: 'claude-opus-5-5', lane: 'max' },
  });

  store.upsertCard({
    fingerprint: 'e2e_open_draft',
    kind: 'outbound_draft',
    workspace: 'ws-beta',
    priority: 'high',
    basePriority: 'high',
    score: 85,
    status: 'open',
    title: 'Client Thread: Confirm Thursday call',
    summary: 'Send draft confirmation to Partner One',
    body: '**Draft for Partner One, WhatsApp**\nHi *Partner One*, confirming Thursday at 15:00.',
    recommendedDefault: 'wait',
    defaultDeadlinePkt: null,
    reversibleDefault: false,
    items: [
      {
        ask: 'Send draft confirmation to Partner One',
        defaultAction: 'wait',
        reversible: false,
        deadlinePkt: null,
      },
    ],
    threadId: 'thread-e2e-2',
    threadTitle: 'Client Thread',
    threadLink: 't3-thread://v2/env-e2e/thread-e2e-2',
    sourceRef: 't3:thread-e2e-2',
    sender: 'Client Thread',
    channel: 'T3 Thread',
    buriedTurns: 0,
    askCreatedAt: nowIso,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: {
      draftBody: 'Hi *Partner One*, confirming Thursday at 15:00.',
      draftContact: 'Partner One',
      draftChannel: 'WhatsApp',
    },
  });

  store.upsertCard({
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
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    reversibleDefault: false,
    items: [],
    threadId: null,
    threadTitle: null,
    threadLink: null,
    sourceRef: 't3:snoozed',
    sender: 'Benchmarks',
    channel: 'T3 Thread',
    buriedTurns: 0,
    askCreatedAt: nowIso,
    snoozedUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: {},
  });

  store.replaceWorkstreams([
    {
      id: 'ws_thread-e2e-1',
      workspace: 'ws-alpha',
      title: 'Release Thread',
      threadId: 'thread-e2e-1',
      threadLink: 't3-thread://v2/env-e2e/thread-e2e-1',
      status: 'needs_you',
      activeProvider: 'claude-slot-a',
      activeModel: 'claude-opus-5-5',
      lane: 'max',
      blockedOnMeCount: 1,
      waitingOnOthersCount: 1,
      runningWorkersCount: 0,
      itemCount: 42,
      compactionRisk: false,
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
      runningSummary: [],
      lastActivityAt: nowIso,
    },
  ]);

  store.replaceProjects([
    {
      id: 'proj-alpha-1',
      title: 'Alpha Service',
      workspace: 'ws-alpha',
      defaultProvider: 'claude-slot-b',
      defaultModel: 'claude-opus-5-5',
    },
    {
      id: 'proj-beta-2',
      title: 'Beta Portal',
      workspace: 'ws-beta',
      defaultProvider: 'claude-slot-b',
      defaultModel: 'claude-sonnet-5-5',
    },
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
      fiveHourResetsAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      sevenDayResetsAt: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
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

  store.upsertCommsItem({
    id: 'comm_e2e_email',
    workspace: 'ws-alpha',
    channel: 'Email',
    direction: 'inbound',
    state: 'needs_reply',
    contact: 'Jordan Lee',
    subject: 'Q4 Scope · 2026-12-18',
    preview: 'Jordan Lee: Ready to review the draft contract',
    fullText: 'Ready to review the draft contract before Friday.',
    sourceFile: '2026-12-18-jordan-zoho-0600.md',
    threadId: null,
    threadLink: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  store.upsertCommsItem({
    id: 'comm_e2e_call',
    workspace: 'ws-beta',
    channel: 'Calls',
    direction: 'inbound',
    state: 'waiting',
    contact: 'Partner Weekly Sync',
    subject: 'Partner Weekly Sync · 2026-12-18',
    preview: 'Shipping timeline locked for next Tuesday.',
    fullText: '## What was said\n\n1. **Shipping timeline locked.** Release next Tuesday.',
    sourceFile: '2026-12-18-partner-call-1-transcript.md',
    threadId: null,
    threadLink: null,
    createdAt: nowIso,
    updatedAt: nowIso,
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
      id: 'host:local-resources',
      category: 'host',
      name: 'Host: synthetic',
      state: 'ok',
      summary: 'RAM 8/64 GiB · Load 0.40',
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

async function main() {
  const distIndex = path.join(REPO_ROOT, 'server', 'dist', 'index.js');
  const webIndex = path.join(REPO_ROOT, 'web', 'dist', 'index.html');
  assert.ok(fs.existsSync(distIndex), 'Build server first (`pnpm build`) before running `pnpm test:ui`');
  assert.ok(fs.existsSync(webIndex), 'Build web first (`pnpm build`) before running `pnpm test:ui`');

  const chromeBin = findChromeBin();
  const port = await findFreePort();
  const { createApp } = await import(distIndex);
  const { app, store } = await createApp({
    dbPath: ':memory:',
    disableTimer: true,
    configOverride: {
      port,
      host: '127.0.0.1',
      apiToken: null,
      t3HistoryBin: '/bin/false',
      t3CliBin: '/bin/false',
      workspaces: [
        {
          id: 'ws-alpha',
          label: 'Alpha',
          threadTitlePatterns: [],
          commsFilePatterns: [],
          trackerSources: ['linear'],
        },
        {
          id: 'ws-beta',
          label: 'Beta',
          threadTitlePatterns: [],
          commsFilePatterns: [],
          trackerSources: [],
        },
      ],
    },
  });

  seedSyntheticFixtures(store);
  const address = await app.listen({ port, host: '127.0.0.1' });
  const baseUrl = address.startsWith('http') ? address : `http://${address}`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-e2e-chrome-'));

  let chromeProc = null;
  let cdp = null;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const launched = await launchChrome(chromeBin, userDataDir, 'about:blank');
    chromeProc = launched.proc;
    cdp = new CdpClient(launched.wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        'Uncaught exception';
      pageErrors.push(desc);
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        consoleErrors.push(params.args?.map((a) => a.value ?? a.description).join(' ') || 'console.error');
      }
    });
    // Navigate explicitly AFTER attaching Runtime/Log listeners so early boot exceptions are captured
    const loaded = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: baseUrl });
    await Promise.race([loaded, new Promise((r) => setTimeout(r, 4000))]);

    // 1. Wait for Needs You view + synthetic card + Markdown <ol start="3"> & inline <code>
    await cdp.waitFor(
      `document.body.innerText.includes('Approve') && document.body.innerText.includes('prod-db-cutover')`,
      'Needs You initial card render'
    );
    const hasInlineCodeAndOrderedStart = await cdp.evalJs(`(() => {
      const codes = Array.from(document.querySelectorAll('code')).map((c) => c.textContent);
      const ol = document.querySelector('ol[start="3"]');
      return codes.includes('prod-db-cutover') && Boolean(ol);
    })()`);
    assert.equal(hasInlineCodeAndOrderedStart, true, 'Expected inline <code> and <ol start="3"> in MarkdownText');

    // 2. Snoozed status tab stays selected (regression guard against tab snap-back)
    await cdp.clickButtonByText('Snoozed');
    await cdp.waitFor(
      `document.body.innerText.includes('Revisit benchmark threshold tomorrow')`,
      'Snoozed tab content'
    );
    await new Promise((r) => setTimeout(r, 350));
    const stillSnoozed = await cdp.evalJs(`document.body.innerText.includes('Revisit benchmark threshold tomorrow')`);
    assert.equal(stillSnoozed, true, 'Snoozed tab snapped back unexpectedly');
    await cdp.clickButtonByText('Open');
    await cdp.waitFor(`document.body.innerText.includes('Send draft confirmation')`, 'Return to Open tab');

    // 3. Workspace filter switching (All -> Beta -> All)
    await cdp.clickButtonByText('Beta');
    await cdp.waitFor(
      `document.body.innerText.includes('Partner One') && !document.body.innerText.includes('prod-db-cutover')`,
      'Beta workspace filter'
    );
    await cdp.clickButtonByText('All');
    await cdp.waitFor(`document.body.innerText.includes('prod-db-cutover')`, 'Reset workspace filter to All');

    // 4. Activity Drawer open & Escape close
    await cdp.clickAriaLabel('Recent activity');
    await cdp.waitFor(
      `document.body.innerText.includes('Recent activity') && document.body.innerText.includes('Synthetic E2E audit entry')`,
      'Activity drawer render'
    );
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.waitFor(`!document.body.innerText.includes('Synthetic E2E audit entry')`, 'Activity drawer close on Escape');

    // 5. Command Palette open, filter, and Escape close
    await cdp.clickButtonByText('Search');
    await cdp.waitFor(`Boolean(document.querySelector('[aria-label="Command palette"]'))`, 'Command palette open');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.waitFor(`!document.querySelector('[aria-label="Command palette"]')`, 'Command palette close on Escape');

    // 6. Workstreams view: rich PR CI failing badge + diff stats + New Workstream modal
    await cdp.clickButtonByText('Workstreams');
    await cdp.waitFor(
      `document.body.innerText.includes('CI failing') && document.body.innerText.includes('+12') && document.body.innerText.includes('Move to slot-b')`,
      'Workstreams PR diagnostics and quota failover CTA'
    );
    await cdp.clickButtonByText('New workstream');
    await cdp.waitFor(
      `Boolean(document.querySelector('[aria-label="Start new workstream"]')) && (document.querySelector('#nw-project')?.textContent || '').includes('Alpha Service')`,
      'NewWorkstreamModal with synced projects'
    );
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.waitFor(`!document.querySelector('[aria-label="Start new workstream"]')`, 'NewWorkstreamModal close');

    // 7. Comms view: channel pills (Email + Calls) filter cleanly
    await cdp.clickButtonByText('Comms');
    await cdp.waitFor(
      `document.body.innerText.includes('Jordan Lee') && document.body.innerText.includes('Partner Weekly Sync')`,
      'Comms view multi-channel render'
    );
    await cdp.clickButtonByText('Calls');
    await cdp.waitFor(
      `document.body.innerText.includes('Partner Weekly Sync') && !document.body.innerText.includes('Jordan Lee')`,
      'Comms Calls channel filter'
    );

    // 8. Health view: dual 5h/7d quota bars, batch failover CTA, tracker due-date filters
    await cdp.clickButtonByText('Health');
    await cdp.waitFor(
      `document.body.innerText.includes('5-hour window') && document.body.innerText.includes('Reassign 1 stream to slot-b') && document.body.innerText.includes('ENG-101')`,
      'Health view dual quota bars, batch failover, and trackers'
    );
    await cdp.clickButtonByText('Overdue');
    await cdp.waitFor(
      `document.body.innerText.includes('ENG-101') && !document.body.innerText.includes('ENG-102')`,
      'Tracker Overdue filter'
    );

    // 9. Theme toggle switches html.dark class AND meta[name="theme-color"] cleanly
    const darkBefore = await cdp.evalJs(`document.documentElement.classList.contains('dark')`);
    await cdp.clickAriaLabel('Toggle theme');
    const darkAfter = await cdp.evalJs(`document.documentElement.classList.contains('dark')`);
    assert.notEqual(darkBefore, darkAfter, 'Theme toggle should flip html.dark class');
    const themeColor = await cdp.evalJs(`document.querySelector('meta[name="theme-color"]')?.getAttribute('content')`);
    assert.equal(themeColor, darkAfter ? '#141311' : '#FAF8F4', 'theme-color meta should match active theme');

    // 10. Keyboard shortcuts modal opens via click and closes on Escape
    await cdp.clickButtonByText('Needs you');
    await cdp.waitFor(`document.body.innerText.includes('Approve')`, 'Return to Needs You for shortcuts & batch test');
    await cdp.clickAriaLabel('Keyboard shortcuts');
    await cdp.waitFor(
      `Boolean(document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]')) && document.body.innerText.includes('Hold Space')`,
      'ShortcutsModal render'
    );
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.waitFor(
      `!document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]')`,
      'ShortcutsModal close on Escape'
    );

    // 11. Batch select mode marks all visible cards done and Undo restores them cleanly
    await cdp.clickButtonByText('Select');
    await cdp.waitFor(`document.body.innerText.includes('Select all (2)')`, 'Batch select toolbar');
    await cdp.clickButtonByText('Select all (2)');
    await cdp.waitFor(`document.body.innerText.includes('2 selected')`, 'All 2 open cards selected');
    await cdp.clickButtonByText('Mark done');
    await cdp.waitFor(
      `document.body.innerText.includes('No open cards in this view') && document.body.innerText.includes('Undo')`,
      'Batch mark done clears open queue and shows Undo toast'
    );
    await cdp.clickButtonByText('Undo');
    await cdp.waitFor(
      `document.body.innerText.includes('prod-db-cutover') && document.body.innerText.includes('Partner One')`,
      'Batch undo restores open cards'
    );

    // 12. Mobile viewport (390x844) drill-in and back navigation with zero horizontal overflow
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.waitFor(`document.body.innerText.includes('Approve')`, 'Mobile Needs You list');
    const overflowPx = await cdp.evalJs(
      `Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)`
    );
    assert.ok(overflowPx <= 2, `Expected zero horizontal overflow on 390px mobile viewport, got ${overflowPx}px`);
    await cdp.clickButtonByText('prod-db-cutover');
    await cdp.waitFor(`document.body.innerText.includes('Back to Needs you')`, 'Mobile card detail drill-in');
    await cdp.clickButtonByText('Back to Needs you');
    await cdp.waitFor(`!document.body.innerText.includes('Back to Needs you')`, 'Mobile return to queue');

    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);

    console.log('E2E_UI_SMOKE_PASSED (12/12 flows verified, 0 console/page errors)');
  } catch (err) {
    if (pageErrors.length > 0) console.error('Captured pageErrors:', pageErrors);
    if (consoleErrors.length > 0) console.error('Captured consoleErrors:', consoleErrors);
    throw err;
  } finally {
    cdp?.close();
    if (chromeProc) {
      let killTimer = null;
      chromeProc.once('exit', () => {
        if (killTimer) clearTimeout(killTimer);
      });
      try {
        chromeProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          chromeProc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000);
      killTimer.unref?.();
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    await app.close();
  }
}

main().catch((err) => {
  console.error('E2E_UI_SMOKE_FAILED:', err);
  process.exit(1);
});
