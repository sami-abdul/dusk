#!/usr/bin/env node
// Browser check for setup step 3: Enter imports only while the chosen plan, the sentence on what
// tidying sends and the Import button are fully on screen. Otherwise the first Enter brings them into
// view and focuses Import, and the next one imports. Runs on a throwaway synthetic app with two fake
// plans and a scan stubbed to 3 or 30 projects, at 700 by 600, 390 by 844 and 1280 by 860.
// Usage: node scripts/check-import-enter.mjs (after pnpm build).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bootSyntheticApp, openBrowser, sleep } from './lib/synthetic-app.mjs';

const VIEWPORTS = [
  { name: '700x600', width: 700, height: 600, scale: 1 },
  { name: '390x844', width: 390, height: 844, scale: 2, mobile: true },
  { name: '1280x860', width: 1280, height: 860, scale: 1 },
];

/** Gives the scan `n` projects and marks it live, in the page, before the app loads. */
const stubScan = (n) => `(() => {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await real(input, init);
    if (!String(input).includes('/api/onboarding/scan-preview')) return res;
    const body = await res.json();
    const p = body.preview;
    if (p) {
      p.clusters = Array.from({ length: ${n} }, (_, i) => ({ id: 'proj-' + i, label: 'Project ' + (i + 1), suggestedLabel: 'Project ' + (i + 1), threadCount: 3, buriedAskCount: 0, projectCount: 1, mergedFrom: [] }));
      p.connecting = false; p.source = 'live'; p.t3Connected = true; p.notes = [];
    }
    return new Response(JSON.stringify(body), { status: res.status, headers: { 'content-type': 'application/json' } });
  };
})();`;

/** Whether an element is fully inside the window and every ancestor that clips it. */
const FULLY_VISIBLE = `(el) => {
  if (!el) return false;
  const box = el.getBoundingClientRect();
  if (box.height <= 0 || box.width <= 0) return false;
  let top = 0, left = 0, bottom = innerHeight, right = innerWidth;
  for (let up = el.parentElement; up; up = up.parentElement) {
    const s = getComputedStyle(up);
    if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    const c = up.getBoundingClientRect();
    top = Math.max(top, c.top); left = Math.max(left, c.left); bottom = Math.min(bottom, c.bottom); right = Math.min(right, c.right);
  }
  return box.top >= top && box.bottom <= bottom && box.left >= left && box.right <= right;
}`;

const synthetic = await bootSyntheticApp();
fs.writeFileSync(path.join(synthetic.tmpRoot, 't3', 'userdata', 'settings.json'), JSON.stringify({
  providerInstances: {
    claudeAgent: { driver: 'claudeAgent', displayName: 'Claude', enabled: true },
    codex: { driver: 'codex', displayName: 'Codex', enabled: true },
  },
}));
const browser = await openBrowser();
const { cdp } = browser;
const js = (expression) => cdp.evalJs(expression);
const state = () => js(`JSON.stringify({
  step: Number(document.querySelector('[data-onb-step]')?.getAttribute('data-onb-step')),
  sends: (${FULLY_VISIBLE})(document.querySelector('[data-onb-tidy-sends]')),
  button: (${FULLY_VISIBLE})(document.querySelector('[data-onb-continue]')),
  focused: document.activeElement?.hasAttribute('data-onb-continue') ?? false,
})`).then(JSON.parse);
let checks = 0;
const revealed = [];
let script = null;

/** Enter as the browser sends it: one keydown, then, when held, repeats about every 40 ms after 320 ms. */
const ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
const keyDown = (autoRepeat = false) => cdp.send('Input.dispatchKeyEvent', { ...ENTER, type: 'keyDown', text: '\r', autoRepeat });
const keyUp = () => cdp.send('Input.dispatchKeyEvent', { ...ENTER, type: 'keyUp' });
async function holdEnter() {
  await keyDown();
  await sleep(320);
  for (let i = 0; i < 20; i++) {
    await keyDown(true);
    await sleep(40);
  }
  await keyUp();
}
async function doublePress() {
  await keyDown();
  await keyUp();
  await sleep(55);
  await keyDown();
  await keyUp();
}

/** Opens setup on step 3 with `n` projects at `vp`, scrolled to the top with nothing focused. */
async function arrive(n, vp, label) {
  if (script) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
  script = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubScan(n) })).identifier;
  await cdp.setViewport(vp);
  await browser.navigate(synthetic.baseUrl + '/?onboarding=1');
  await cdp.waitFor(`Boolean(document.querySelector('[data-onb-title]'))`, 'setup open');
  for (let i = 0; i < 4 && !(await js(`Boolean(document.querySelector('[data-onb-import]'))`)); i++) {
    await js(`document.querySelector('[data-onb-continue]')?.click()`);
    await sleep(1000);
  }
  await cdp.waitFor(`Boolean(document.querySelector('[data-onb-foot-plan]'))`, `${label}: a plan in the foot`, 20000);
  // Start from the top of every scrolling box, as someone arriving on the step does.
  await js(`(window.scrollTo(0, 0), document.querySelectorAll('*').forEach((el) => { if (el.scrollTop) el.scrollTop = 0; }), document.activeElement?.blur?.(), true)`);
  // Longer than the 600 ms Enter waits after the plan appears, as someone reading the step would be.
  await sleep(700);
  const before = await state();
  return before.sends && before.button;
}

try {
  for (const n of [3, 30]) {
    for (const vp of VIEWPORTS) {
      const label = `${vp.name} with ${n} projects`;

      // One press at a time.
      let shown = await arrive(n, vp, label);
      await keyDown();
      await keyUp();
      await sleep(700);
      let after = await state();
      if (shown) {
        assert.equal(after.step, 4, `${label}: Enter imports when the plan is already on screen`);
        checks += 1;
      } else {
        assert.equal(after.step, 3, `${label}: Enter does not import while the plan is off screen`);
        assert.ok(after.sends && after.button, `${label}: Enter brings the sentence and Import fully on screen`);
        assert.ok(after.focused, `${label}: Enter puts focus on Import`);
        await keyDown();
        await keyUp();
        await sleep(700);
        assert.equal((await state()).step, 4, `${label}: the next Enter imports`);
        checks += 4;
        revealed.push(label);
      }

      // Enter held down: one step at most, and never an import of a plan only just brought into view.
      shown = await arrive(n, vp, label);
      await holdEnter();
      await sleep(300);
      after = await state();
      assert.equal(after.step, shown ? 4 : 3, `${label}: holding Enter moves ${shown ? 'one step' : 'nowhere, it only reveals'}`);
      checks += 1;

      // Two presses 55 ms apart: with the foot off screen, the second falls inside the wait after the reveal.
      shown = await arrive(n, vp, label);
      await doublePress();
      await sleep(300);
      after = await state();
      if (shown) {
        assert.equal(after.step, 5, `${label}: two quick presses with the plan already seen move exactly two steps`);
      } else {
        assert.equal(after.step, 3, `${label}: a second press 55 ms after the reveal does not import`);
      }
      checks += 1;
      console.log(`ok  ${label}: ${shown ? 'on screen' : 'off screen'}; single, held and double presses behave`);
    }
  }
  // The scenario this check exists for: the 700-wide window with 30 projects scrolls the whole page.
  assert.ok(revealed.includes('700x600 with 30 projects'), 'the 700x600 window with 30 projects starts with the foot off screen');
  assert.deepEqual(browser.pageErrors, [], 'no uncaught page errors');
  console.log(`IMPORT_ENTER_CHECK_PASSED (${checks + 2} checks)`);
} catch (err) {
  console.error('IMPORT_ENTER_CHECK_FAILED:', err.message);
  process.exitCode = 1;
} finally {
  await browser.close?.();
  await synthetic.stop();
}
