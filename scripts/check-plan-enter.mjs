#!/usr/bin/env node
// Browser check for the tidying step of setup: Enter agrees to the picked plan only while the sentence on what
// tidying sends and the button that names the plan are fully on screen, and have been for a moment.
// Otherwise the first Enter brings them into view and focuses the button, and the next one agrees.
// With nothing picked, Enter does nothing. Runs on a throwaway synthetic app with two fake plans and
// a scan stubbed to list 2 or 8 of them, at 700 by 600, 390 by 844, 800 by 290, 1280 by 860 and 700 by 320.
// Usage: node scripts/check-plan-enter.mjs (after pnpm build).
import assert from 'node:assert/strict';
import { bootSyntheticApp, connectPlans, openBrowser, sleep } from './lib/synthetic-app.mjs';

/** The tidying step's place in setup. */
const TIDYING = 3;

const WIDE = { name: '1280x860', width: 1280, height: 860, scale: 1 };
const SHORT = { name: '700x320', width: 700, height: 320, scale: 1 };
const VIEWPORTS = [
  { name: '700x600', width: 700, height: 600, scale: 1 },
  { name: '390x844', width: 390, height: 844, scale: 2, mobile: true },
  // A phone held sideways, as its browser leaves it.
  { name: '800x290', width: 800, height: 290, scale: 2, mobile: true },
  WIDE,
  SHORT,
];

/** Lists `n` plans in the scan and marks it live, in the page, before the app loads. */
const stubScan = (n) => `(() => {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await real(input, init);
    if (!String(input).includes('/api/onboarding/scan-preview')) return res;
    const body = await res.json();
    const p = body.preview;
    if (p?.maintenance?.candidates?.length) {
      const [first] = p.maintenance.candidates;
      p.maintenance.candidates = Array.from({ length: ${n} }, (_, i) => p.maintenance.candidates[i] ?? { ...first, providerInstanceId: 'plan-' + i, displayName: 'Plan ' + (i + 1) });
      p.connecting = false; p.source = 'live'; p.t3Connected = true; p.notes = [];
    }
    return new Response(JSON.stringify(body), { status: res.status, headers: { 'content-type': 'application/json' } });
  };
})();`;

/**
 * Turns WebGL off in the page. A headless browser draws the glass of the inbox behind setup in
 * software, which freezes the page for seconds, and these checks time key presses. The glass falls
 * back to a plain look, as it does in a browser without WebGL.
 */
const NO_WEBGL = `(() => {
  const real = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    return String(kind).startsWith('webgl') ? null : real.call(this, kind, ...rest);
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
  return box.top >= top - 1 && box.bottom <= bottom + 1 && box.left >= left - 1 && box.right <= right + 1;
}`;

const synthetic = await bootSyntheticApp();
connectPlans(synthetic);
const browser = await openBrowser();
const { cdp } = browser;
await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_WEBGL });
const js = (expression) => cdp.evalJs(expression);
// The step comes from the header, which changes at once. The old screen stays in the page while it
// fades out, for longer than these checks wait when the browser draws only a few frames a second.
const state = () => js(`JSON.stringify({
  step: Number(document.querySelector('[data-onb-dash][aria-current="step"]')?.getAttribute('data-onb-dash')),
  sentence: (${FULLY_VISIBLE})(document.querySelector('[data-onb-tidy-foot]')),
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
async function pressEnter() {
  await keyDown();
  await keyUp();
}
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
  await pressEnter();
  await sleep(55);
  await pressEnter();
}

/** A click with the mouse, `clicks` times in a row, on the middle of what `selector` finds. */
async function mouse(selector, clicks = 1) {
  const at = JSON.parse(await js(`JSON.stringify((({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(document.querySelector('${selector}').getBoundingClientRect()))`));
  for (let clickCount = 1; clickCount <= clicks; clickCount++) {
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { ...at, type, button: 'left', clickCount });
  }
}

/** Opens a replay of setup on the screen that holds `selector`, listing `n` plans, at `vp`. */
async function open(n, vp, selector) {
  if (script) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
  script = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubScan(n) })).identifier;
  await cdp.setViewport(vp);
  await browser.navigate(synthetic.baseUrl + '/?onboarding=1');
  await cdp.waitFor(`Boolean(document.querySelector('[data-onb-title]'))`, 'setup open');
  for (let i = 0; i < 5 && !(await js(`Boolean(document.querySelector('${selector}'))`)); i++) {
    await js(`document.querySelector('[data-onb-continue]')?.click()`);
    await sleep(1000);
  }
  await cdp.waitFor(`Boolean(document.querySelector('${selector}'))`, `${selector} on screen`, 20000);
}

/** Setup on the tidying step with a plan picked and seen, scrolled to the top with nothing focused. */
async function arrive(n, vp, label, wait = 700) {
  await open(n, vp, '[data-onb-tidying]');
  await cdp.waitFor(`document.querySelectorAll('[data-plan]').length === ${n}`, `${label}: ${n} plans listed`, 20000);
  assert.equal(await js(`document.querySelectorAll('[data-plan][aria-checked="true"]').length`), 0, `${label}: no plan is picked for the person`);
  await js(`document.querySelector('[data-plan]:not([aria-disabled])').click()`);
  // Start from the top of every scrolling box, as someone arriving on the step does.
  await js(`(window.scrollTo(0, 0), document.querySelectorAll('*').forEach((el) => { if (el.scrollTop) el.scrollTop = 0; }), document.activeElement?.blur?.(), true)`);
  // Longer than the 600 ms Enter waits after a pick, as someone reading the step would be.
  await sleep(wait);
  const before = await state();
  return before.sentence && before.button;
}

try {
  for (const n of [2, 8]) {
    for (const vp of VIEWPORTS) {
      const label = `${vp.name} with ${n} plans`;

      // One press at a time.
      let shown = await arrive(n, vp, label);
      await pressEnter();
      await sleep(700);
      let after = await state();
      if (shown) {
        assert.equal(after.step, TIDYING + 1, `${label}: Enter agrees when the sentence and the button are already on screen`);
        checks += 1;
      } else {
        assert.equal(after.step, TIDYING, `${label}: Enter does not agree while they are off screen`);
        assert.ok(after.sentence && after.button, `${label}: Enter brings the sentence and the button fully on screen`);
        assert.ok(after.focused, `${label}: Enter puts focus on the button`);
        await pressEnter();
        await sleep(700);
        assert.equal((await state()).step, TIDYING + 1, `${label}: the next Enter agrees`);
        checks += 4;
        revealed.push(label);
      }

      // Enter held down: one step at most, and never an agreement to a plan only just brought into view.
      shown = await arrive(n, vp, label);
      await holdEnter();
      await sleep(300);
      after = await state();
      assert.equal(after.step, shown ? TIDYING + 1 : TIDYING, `${label}: holding Enter moves ${shown ? 'one step' : 'nowhere, it only reveals'}`);
      checks += 1;

      // Two presses 55 ms apart: with the foot off screen, the second falls inside the wait after the reveal.
      shown = await arrive(n, vp, label);
      await doublePress();
      await sleep(300);
      after = await state();
      if (shown) {
        assert.equal(after.step, TIDYING + 2, `${label}: two quick presses with the plan already seen move exactly two steps`);
      } else {
        assert.equal(after.step, TIDYING, `${label}: a second press 55 ms after the reveal does not agree`);
      }
      checks += 1;
      console.log(`ok  ${label}: ${shown ? 'on screen' : 'off screen'}; single, held and double presses behave`);
    }
  }

  // Leaving the screen before it in a hurry never answers for the plan: a held key, two quick presses and
  // a double-click on its button all stop on the tidying step with nothing picked.
  for (const [name, act] of [
    ['Enter held on the connect screen', holdEnter],
    ['two quick presses on the connect screen', doublePress],
    ['a double-click on its button', () => mouse('[data-onb-continue]', 2)],
  ]) {
    await open(2, WIDE, '[data-onb-map]');
    // The plans are read on this screen already, so they are listed as soon as the tidying step opens.
    await sleep(2000);
    await act();
    await sleep(900);
    assert.equal((await state()).step, TIDYING, `${name} stops on the tidying step`);
    await pressEnter();
    await sleep(700);
    assert.equal((await state()).step, TIDYING, `${name}: Enter with nothing picked stays`);
    checks += 2;
    console.log(`ok  ${name}`);
  }

  // Enter 0, 20 or 60 ms after a pick, before or just after React's effects run, is too soon to agree
  // to it, whether it is the first pick or a change. Pressed from inside the page.
  for (const at of [0, 20, 60]) {
    const label = `Enter ${at} ms after a pick`;
    await arrive(2, WIDE, label);
    await js(`(() => {
      document.querySelector('[data-plan][aria-checked="false"]').click();
      document.activeElement?.blur?.();
      const fire = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      if (${at} === 0) fire(); else setTimeout(fire, ${at});
      return true;
    })()`);
    await sleep(300);
    assert.equal((await state()).step, TIDYING, `${label} does not agree`);
    await sleep(1000);
    await pressEnter();
    await sleep(700);
    assert.equal((await state()).step, TIDYING + 1, `${label}: a normal press a second later agrees`);
    checks += 2;
    console.log(`ok  ${label}`);
  }

  // A click leaves the focus on the card. Enter there is the step's own once the pick has been seen.
  {
    const label = 'Enter after a click on a card';
    await arrive(2, WIDE, label);
    await mouse('[data-plan][aria-checked="false"]');
    const focused = () => js(`document.activeElement?.matches('[data-plan][aria-checked="true"]') === true`);
    assert.ok(await focused(), `${label}: the picked card has the focus`);
    await sleep(1000);
    await pressEnter();
    await sleep(700);
    assert.equal((await state()).step, TIDYING + 1, `${label} agrees to it`);
    checks += 2;
    console.log(`ok  ${label}`);
  }

  // The scenario the reveal exists for: a window too short to show the step's foot on arrival.
  assert.ok(revealed.includes(`${SHORT.name} with 2 plans`), `the ${SHORT.name} window starts with the foot off screen`);
  assert.deepEqual(browser.pageErrors, [], 'no uncaught page errors');
  console.log(`PLAN_ENTER_CHECK_PASSED (${checks + 2} checks)`);
} catch (err) {
  console.error('PLAN_ENTER_CHECK_FAILED:', err.message);
  process.exitCode = 1;
} finally {
  await browser.close?.();
  await synthetic.stop();
}
