#!/usr/bin/env node
/**
 * Captures the app's main screens from synthetic fixtures, at 2x scale.
 *
 *   node scripts/capture-screens.mjs [--out <dir>] [--prefix <name>]
 *
 * Needs a build (`pnpm build`) and a local Chrome. Output defaults to data/screens, which git ignores.
 */

import fs from 'node:fs';
import path from 'node:path';
import { bootSyntheticApp, openBrowser, REPO_ROOT, sleep } from './lib/synthetic-app.mjs';

function readArg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const outDir = path.resolve(readArg('out', path.join(REPO_ROOT, 'data', 'screens')));
const prefix = readArg('prefix', 'screen');

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const synthetic = await bootSyntheticApp();
  const browser = await openBrowser();
  const { cdp } = browser;
  const written = [];

  const settle = async (ms = 1300) => {
    // Let fonts, springs and the glass canvases come to rest before the capture
    await cdp.evalJs(`document.fonts.ready.then(() => true)`);
    await sleep(ms);
  };
  const shot = async (name) => {
    await settle();
    written.push(await cdp.screenshot(path.join(outDir, `${prefix}-${name}.png`)));
  };
  const openCard = async (needle) => {
    await cdp.evalJs(`(() => {
      const rows = Array.from(document.querySelectorAll('[data-queue-row]'));
      rows.find((row) => (row.textContent || '').includes(${JSON.stringify(needle)}))?.click();
    })()`);
    await cdp.waitFor(
      `(document.querySelector('[data-card-detail]')?.textContent || '').includes(${JSON.stringify(needle)}) || Boolean(document.querySelector('[data-chat-variant="ask"]'))`,
      `card "${needle}" open`
    );
  };
  const setTheme = async (dark) => {
    const isDark = await cdp.evalJs(`document.documentElement.classList.contains('dark')`);
    if (isDark !== dark) await cdp.click('[data-theme-toggle]', 'theme toggle');
    await cdp.waitFor(`document.documentElement.classList.contains('dark') === ${dark}`, 'theme applied');
  };

  try {
    await cdp.setViewport({ width: 1440, height: 900, scale: 2 });
    await browser.navigate(synthetic.baseUrl);
    await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length >= 3`, 'queue rendered');

    // Inbox: the urgent card with its thread, the ask and four decisions
    await openCard('prod-db-cutover');
    await cdp.waitFor(`document.querySelectorAll('[data-chat-row]').length >= 3`, 'thread bubbles');
    await shot('inbox-light');

    await setTheme(true);
    await shot('inbox-dark');
    await setTheme(false);

    // Rich content: table, CSV, image and HTML preview in one ask
    await cdp.setViewport({ width: 1440, height: 1500, scale: 2 });
    await openCard('weekly report');
    await cdp.waitFor(`Boolean(document.querySelector('[data-md-table]'))`, 'markdown table');
    await cdp.waitFor(`Boolean(document.querySelector('[data-csv-table]'))`, 'CSV table');
    await cdp.waitFor(
      `Array.from(document.querySelectorAll('[data-image-card] img')).some((img) => img.complete && img.naturalWidth > 0)`,
      'chart image loaded'
    );
    await shot('artifacts-light');
    await cdp.setViewport({ width: 1440, height: 900, scale: 2 });

    // Comms: the default tab holds exactly the people who are waiting
    await cdp.click('[data-nav="comms"]', 'Comms nav');
    await cdp.waitFor(`document.querySelectorAll('[data-comms-row]').length >= 1`, 'comms rows');
    await cdp.evalJs(`(() => {
      const rows = Array.from(document.querySelectorAll('[data-comms-row]'));
      (rows.find((row) => (row.textContent || '').includes('Contact A')) ?? rows[0])?.click();
    })()`);
    await cdp.waitFor(`document.querySelectorAll('[data-comms-detail] [data-chat-row]').length >= 2`, 'comms bubbles');
    await shot('comms-light');

    await cdp.click('[data-nav="workstreams"]', 'Workstreams nav');
    await cdp.waitFor(`document.querySelector('[data-workstream-title]')`, 'workstreams');
    await cdp.clickText('Payments');
    await cdp.waitFor(`document.body.innerText.includes('PAY-42')`, 'tracker issues');
    await shot('workstreams-light');

    await cdp.click('[data-nav="health"]', 'Health nav');
    await cdp.waitFor(`document.body.innerText.includes('All connectors healthy')`, 'health');
    await shot('health-light');

    // Settings, Connectors, then the setup tour's tools screen, replayed from Settings
    await browser.navigate(`${synthetic.baseUrl}/?view=settings&tab=connectors`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-connectors-view]'))`, 'connectors view');
    await shot('settings-connectors-light');
    await browser.navigate(`${synthetic.baseUrl}/?view=settings`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-onb-replay]'))`, 'setup replay button');
    await cdp.click('[data-onb-replay]', 'replay setup');
    for (let step = 1; step < 5; step++) {
      await cdp.waitFor(`document.querySelector('[data-onb-step]')?.getAttribute('data-onb-step') === '${step}'`, `setup step ${step}`);
      await sleep(900);
      // Step 4 goes on once a plan is picked. A host without one has no card to pick.
      if (step === 4) await cdp.evalJs(`document.querySelector('[data-plan]')?.click()`);
      await cdp.click('[data-onb-continue]', `continue from step ${step}`);
    }
    await cdp.waitFor(`document.querySelector('[data-onb-step]')?.getAttribute('data-onb-step') === '5'`, 'setup step 5');
    await shot('setup-tools-light');
    // After the machine check, with GitHub's ways to connect open
    if (await cdp.evalJs(`Boolean(document.querySelector('[data-onb-run-check]'))`)) {
      await cdp.click('[data-onb-run-check]', 'check this machine');
      await cdp.waitFor(`Boolean(document.querySelector('[data-onb-check-result]'))`, 'check result');
      await cdp.click('[data-onb-connect="github"]', 'connect GitHub');
      await shot('setup-tools-checked-light');
    }
    await cdp.click('[data-onb-close]', 'close the replay');

    // Phone: the queue, then the same urgent card
    await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
    await cdp.click('[data-nav="inbox"]', 'Needs you tab');
    await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length >= 3`, 'phone queue');
    await shot('mobile-queue-light');
    await openCard('prod-db-cutover');
    await shot('mobile-light');

    if (browser.pageErrors.length > 0 || browser.consoleErrors.length > 0) {
      console.error('Page errors:', browser.pageErrors);
      console.error('Console errors:', browser.consoleErrors);
      process.exitCode = 1;
    }
    for (const file of written) console.log(file);
  } finally {
    await browser.close();
    await synthetic.stop();
  }
}

main().catch((err) => {
  console.error('CAPTURE_FAILED:', err);
  process.exit(1);
});
