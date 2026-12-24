/** Chrome as it is installed on this Mac, and WebKit, the engine Safari runs on, both through Playwright. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const PLAYWRIGHT = '1.66.1';

/** Playwright is fetched for the check and is no part of the product, so it stays out of the lockfile. */
export function installBrowsers(temp) {
  const home = path.join(temp, 'playwright');
  if (!fs.existsSync(path.join(home, 'node_modules', 'playwright'))) {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'package.json'), '{"private":true}\n');
    execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', `playwright@${PLAYWRIGHT}`], { cwd: home, stdio: 'inherit' });
    execFileSync('node', ['node_modules/playwright/cli.js', 'install', 'webkit'], { cwd: home, stdio: 'inherit' });
  }
  const { chromium, webkit } = createRequire(path.join(home, 'package.json'))('playwright');
  return {
    chrome: { name: 'Chrome', launch: () => chromium.launch({ channel: 'chrome' }) },
    safari: { name: "Safari's engine", launch: () => webkit.launch() },
  };
}

/**
 * A page that notes what a person would only see as "it does not work": errors, and requests that fail.
 * `notes` holds what is this machine's fault and not the page's: its graphics card is a virtual one, and WebKit
 * loses it now and then.
 */
export async function openPage(browser, { width = 1440, height = 900, dark = false, phone = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: dark ? 'dark' : 'light',
    deviceScaleFactor: phone ? 3 : 2,
    hasTouch: phone,
  });
  const page = await context.newPage();
  const faults = [];
  const notes = [];
  const where = () => new URL(page.url()).search || new URL(page.url()).pathname;
  page.on('pageerror', (err) => faults.push(`error on the page: ${err.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (/^WebGL: context lost/.test(message.text())) notes.push(`${message.text()} on ${where()}`);
    else faults.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) faults.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? '';
    // The live stream is cut when the page moves on, which is no fault.
    if (!/abort|cancel/i.test(reason)) faults.push(`no answer: ${request.method()} ${new URL(request.url()).pathname} ${reason}`);
  });
  return { page, faults, notes, close: () => context.close() };
}

const MAIN_BUTTON = '[data-onb-step] :is([data-onb-continue], [data-onb-finish])';
/** Step 2's way on without a machine. These Macs have no T3, so its main button only tries again. */
const WITHOUT_BUTTON = '[data-onb-step] [data-onb-without]';

/** The tidying step picks no plan for the person, so the walk takes the first that can run. */
async function pickPlan(page) {
  if ((await page.locator('[data-onb-tidying]').count()) === 0) return;
  await page.locator('[data-onb-tidying][aria-busy="false"]').waitFor({ timeout: 30_000 });
  const plan = page.locator('[data-plan]:not([aria-disabled="true"])').first();
  if ((await plan.count()) > 0) await plan.click();
}

/**
 * Goes through setup by its main button, as someone does who takes every step as offered, and goes on
 * without a machine where step 2 offers that. It makes a picture of each screen, and stops with the
 * words on the screen when the button cannot be pressed or leads nowhere. `at` runs on a step before
 * its button is pressed, by the step's title.
 */
export async function walkSetup(page, { shot, at = {}, steps = 12 }) {
  const seen = [];
  await page.locator('[data-onb-step]').waitFor({ timeout: 20_000 });
  for (let i = 0; i < steps; i++) {
    await page.waitForTimeout(900);
    const step = await page.locator('[data-onb-step]').getAttribute('data-onb-step');
    const title = (await page.locator(`#onb-title-${step}`).innerText()).trim();
    const words = async () => (await page.locator('[data-onboarding]').innerText()).replace(/\n{2,}/g, '\n').trim();
    if (at[title]) await at[title](page);
    await pickPlan(page);
    await shot(`setup-${step}`);
    const without = page.locator(WITHOUT_BUTTON);
    const button = (await without.count()) > 0 ? without : page.locator(MAIN_BUTTON);
    const label = (await button.innerText()).replace(/\s+/g, ' ').replace(/↵/g, '').trim();
    seen.push({ step, title, button: label, words: await words() });
    try {
      await button.click({ timeout: 30_000 });
      await page.waitForFunction(
        (from) => {
          const now = document.querySelector('[data-onb-step]');
          return !now || now.getAttribute('data-onb-step') !== from;
        },
        step,
        { timeout: 30_000 },
      );
    } catch {
      await shot(`setup-${step}-stuck`);
      throw new Error(`Step ${step}, "${title}", did not move on after "${label}". On the screen:\n${await words()}`);
    }
    if ((await page.locator('[data-onboarding]').count()) === 0) return seen;
  }
  throw new Error(`Setup did not end after ${steps} steps.`);
}

/** Opens every main screen and makes a picture of each. */
export async function walkScreens(page, base, { shot }) {
  const words = {};
  for (const view of ['inbox', 'workstreams', 'comms', 'health', 'settings']) {
    await page.goto(`${base}/?view=${view}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    words[view] = (await page.locator('body').innerText()).replace(/\n{2,}/g, '\n').trim();
    if (!words[view]) throw new Error(`The ${view} screen is empty.`);
    await shot(view);
  }
  return words;
}
