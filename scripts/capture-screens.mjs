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
import { pathToFileURL } from 'node:url';
import { storeCommsPeople } from './lib/comms-fixture.mjs';
import { foundWork, standInForFinding } from './lib/found-work.mjs';
import { bootSyntheticApp, connectPlans, openBrowser, REPO_ROOT, sleep } from './lib/synthetic-app.mjs';

function readArg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const outDir = path.resolve(readArg('out', path.join(REPO_ROOT, 'data', 'screens')));
const prefix = readArg('prefix', 'screen');

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  // Workstreams shows made-up work in several groups, more than the server would find in the fixtures
  const finding = path.join(REPO_ROOT, 'server/dist/workstreams/found/service.js');
  if (!fs.existsSync(finding)) throw new Error('There is no build yet. Run `pnpm build` first.');
  const { FoundWorkstreams } = await import(pathToFileURL(finding));
  standInForFinding(FoundWorkstreams, foundWork());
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

    // Comms with its own people, in the three forms of the screen: three columns, two with the panel
    // over them, and one at a time on a phone
    for (const { id } of synthetic.store.listComms()) synthetic.store.updateCommsState(id, 'archived');
    storeCommsPeople(synthetic.store, Date.now());
    for (const [name, size] of [
      ['comms', { width: 1440, height: 900, scale: 2 }],
      ['comms-folded', { width: 1100, height: 760, scale: 2 }],
      ['mobile-comms', { width: 390, height: 844, scale: 2, mobile: true }],
    ]) {
      await cdp.setViewport(size);
      for (const theme of ['light', 'dark']) {
        await browser.navigate(`${synthetic.baseUrl}/?view=comms`);
        await cdp.waitFor(`document.querySelectorAll('[data-comms-row]').length >= 5`, 'comms rows');
        await setTheme(theme === 'dark');
        if (size.mobile) await shot(`${name}-people-${theme}`);
        await cdp.evalJs(`[...document.querySelectorAll('[data-comms-row]')].find((row) => row.textContent.includes('Dana Reyes')).click()`);
        await cdp.waitFor(`document.querySelectorAll('[data-comms-detail] [data-chat-row]').length >= 2`, 'comms bubbles');
        await shot(`${name}-${theme}`);
        if (name === 'comms') continue;
        await cdp.click('[data-open-about]', 'the panel');
        await cdp.waitFor(`Boolean(document.querySelector('[data-about-layer] [data-about-state="ready"]'))`, 'the panel');
        await shot(`${name}-about-${theme}`);
      }
    }

    // Workstreams in its three forms: the list with the panel, the list alone, and one at a time on a phone
    for (const [name, size] of [
      ['workstreams', { width: 1440, height: 900, scale: 2 }],
      ['workstreams-folded', { width: 1100, height: 760, scale: 2 }],
      ['mobile-workstreams', { width: 390, height: 844, scale: 2, mobile: true }],
    ]) {
      await cdp.setViewport(size);
      for (const theme of ['light', 'dark']) {
        await browser.navigate(`${synthetic.baseUrl}/?view=workstreams`);
        await cdp.waitFor(`document.querySelectorAll('[data-work-row]').length >= 5`, 'the workstreams');
        await setTheme(theme === 'dark');
        if (size.mobile) await shot(`${name}-list-${theme}`);
        await cdp.pointerClick('[data-work-row="shop"] .work-name', 'the online shop');
        // Out of the way, or its row shows what it shows under a mouse
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        await cdp.waitFor(`Boolean(document.querySelector('${size.mobile ? '[data-work-side="page"] ' : ''}[data-work-panel="shop"] [data-work-wait="you"]'))`, 'what needs the person there');
        await shot(`${name}-${theme}`);
        if (name === 'workstreams-folded') continue;
        if (size.mobile) await browser.navigate(`${synthetic.baseUrl}/?view=workstreams`);
        await cdp.waitFor(`Boolean(document.querySelector('[data-work-row="subscriptions"]'))`, 'the workstream with something finished');
        await cdp.pointerClick('[data-work-row="subscriptions"] .work-name', 'the one with something finished');
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        await cdp.waitFor(`Boolean(document.querySelector('[data-work-panel="subscriptions"] [data-work-report]'))`, 'what is finished there');
        await shot(`${name}-done-${theme}`);
      }
    }
    await cdp.setViewport({ width: 1440, height: 900, scale: 2 });
    await browser.navigate(synthetic.baseUrl);
    await setTheme(false);

    connectPlans(synthetic);
    await cdp.click('[data-nav="health"]', 'Health nav');
    await cdp.waitFor(`document.body.innerText.includes('Everything works') && document.querySelector('[data-health-section="plans"]')`, 'health');
    await shot('health-light');

    // Settings, Connectors, then the setup tour's tidying, tools and workstreams screens, replayed from Settings
    await browser.navigate(`${synthetic.baseUrl}/?view=settings&tab=connectors`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-connectors-view]'))`, 'connectors view');
    await shot('settings-connectors-light');
    await browser.navigate(`${synthetic.baseUrl}/?view=settings`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-onb-replay]'))`, 'setup replay button');
    await cdp.click('[data-onb-replay]', 'replay setup');
    for (let step = 1; step < 4; step++) {
      await cdp.waitFor(`document.querySelector('[data-onb-step]')?.getAttribute('data-onb-step') === '${step}'`, `setup step ${step}`);
      await sleep(900);
      // The tidying step goes on once a plan is picked.
      if (step === 3) {
        await cdp.waitFor(`Boolean(document.querySelector('[data-onb-tidying] [data-plan]'))`, 'the plans');
        await sleep(900);
        await cdp.click('[data-onb-tidying] [data-plan]', 'pick a plan for tidying');
        await cdp.waitFor(`Boolean(document.querySelector('[data-onb-tidying] [data-plan][aria-checked="true"]'))`, 'the plan is picked');
        await shot('setup-tidying-light');
      }
      await cdp.click('[data-onb-continue]', `continue from step ${step}`);
    }
    await cdp.waitFor(`document.querySelector('[data-onb-step]')?.getAttribute('data-onb-step') === '4'`, 'setup step 4');
    // The scan waits for a yes. The picture holds what it found.
    await cdp.click('[data-onb-run-check]', 'look for tools');
    await cdp.waitFor(`Boolean(document.querySelector('[data-onb-check-result]'))`, 'scan result');
    await shot('setup-tools-light');
    await cdp.click('[data-onb-continue]', 'continue from step 4');
    await cdp.waitFor(`Boolean(document.querySelector('[data-onb-work="list"]'))`, 'the workstreams of setup');
    await shot('setup-workstreams-light');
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
