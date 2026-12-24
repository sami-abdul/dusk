/** Chrome as it is installed on this Mac, and WebKit, the engine Safari runs on, both through Playwright. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { insist } from './outside.mjs';
import { closedNow, pointNow } from './report.mjs';

const PLAYWRIGHT = '1.66.1';

/** Playwright is fetched for the check and is no part of the product, so it stays out of the lockfile. */
export function installBrowsers(temp) {
  const home = path.join(temp, 'playwright');
  if (!fs.existsSync(path.join(home, 'node_modules', 'playwright'))) {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'package.json'), '{"private":true}\n');
    insist(() => execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', `playwright@${PLAYWRIGHT}`], { cwd: home, stdio: 'inherit' }));
  }
  // It ends at once when WebKit is there.
  insist(() => execFileSync('node', ['node_modules/playwright/cli.js', 'install', 'webkit'], { cwd: home, stdio: 'inherit' }));
  const { chromium, webkit } = createRequire(path.join(home, 'package.json'))('playwright');
  return {
    chrome: { name: 'Chrome', launch: (options) => chromium.launch({ channel: 'chrome', ...options }) },
    safari: { name: "Safari's engine", launch: () => webkit.launch() },
  };
}

const NOT_LOADED = 'Failed to load resource:';
const pathOf = (url) => (URL.canParse(url) ? new URL(url).pathname : url);

/** Before a fault that is none, since the check caused it and the page got over it. The list still shows it. */
const EXPECTED = 'as it should be: ';

/**
 * A page that notes what a person would only see as "it does not work": errors, and requests that fail, each with
 * the point it came in.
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
  const met = (fault) => faults.push(`${fault}, in "${pointNow()}"`);
  const where = () => new URL(page.url()).search || new URL(page.url()).pathname;
  page.on('pageerror', (err) => met(`error on the page: ${err.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (/^WebGL: context lost/.test(message.text())) notes.push(`${message.text()} on ${where()}`);
    else met(`console: ${message.text()}${message.text().startsWith(NOT_LOADED) ? ` at ${pathOf(message.location().url)}` : ''}`);
  });
  page.on('response', (response) => {
    // The messages from further back are a question of their own.
    const asked = `${response.request().method()} ${pathOf(response.url())}${/[?&]before=/.test(response.url()) ? ' before' : ''}`;
    const missed = `503 ${asked} while something was closed`;
    if (response.status() < 400) {
      // The page asked for that conversation again, and has it now.
      faults.forEach((one, at) => {
        if (one.startsWith(`${missed}, `)) faults[at] = `${EXPECTED}${one}`;
      });
    } else if (response.status() === 503 && closedNow() && /^GET \/api\/threads\/[^/]+\/messages/.test(asked)) met(missed);
    else met(`${response.status()} ${asked}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? '';
    // The live stream is cut when the page moves on, which is no fault.
    if (!/abort|cancel/i.test(reason)) met(`no answer: ${request.method()} ${new URL(request.url()).pathname} ${reason}`);
  });
  return { page, faults, notes, close: () => context.close() };
}

/** The console repeats a request that failed. Its line counts when nothing else tells of that address. */
const repeated = (one, faults) => {
  const [, path] = one.startsWith(`console: ${NOT_LOADED}`) ? / at (\S+), in "/.exec(one) ?? [] : [];
  return path && faults.some((other) => !other.startsWith('console: ') && [',', ' '].some((end) => other.includes(` ${path}${end}`)));
};

/** What an open page met, without what it got over by itself, such as what a restart cuts off. Each once for a point. */
export const realFaults = (faults) => [...new Set(faults)].filter((one) => !one.startsWith(EXPECTED) && !repeated(one, faults)
  && !/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_INCOMPLETE_CHUNKED_ENCODING/.test(one));

const MAIN_BUTTON = '[data-onb-step] :is([data-onb-continue], [data-onb-finish])';

/** The button that leads on: the main one, or without a T3 to connect the one that goes on without. */
async function wayOn(page) {
  const without = page.locator('[data-onb-step] [data-onb-without]');
  const main = page.locator(MAIN_BUTTON);
  return (await without.count()) > 0 && /Try again/.test(await main.innerText()) ? without : main;
}

/** The step that setup is on. In between two there is none. */
const stepNow = (page) => page.evaluate(() => document.querySelector('[data-onb-step]')?.getAttribute('data-onb-step') ?? 'none');

/** Waits until a step has come to rest and shows what it reads, such as the list of tools. */
async function stepIsThere(page) {
  await page.waitForTimeout(1200);
  await page.waitForFunction(() => !document.querySelector('[data-onb-step] :is([aria-busy="true"], [data-onb-looking])'), null, { timeout: 30_000 });
}

/** The tidying step picks no plan for the person, so the walk takes the first that can run, or else the first one anyway. */
async function pickPlan(page) {
  if ((await page.locator('[data-onb-tidying]').count()) === 0) return;
  await page.locator('[data-onb-tidying][aria-busy="false"]').waitFor({ timeout: 30_000 });
  const ready = page.locator('[data-plan]:not([aria-disabled="true"])');
  const plan = (await ready.count()) > 0 ? ready : page.locator('[data-plan-anyway]');
  if ((await plan.count()) > 0) await plan.first().click();
}

/**
 * Goes through setup by its main button, as someone does who takes every step as offered, and goes on
 * without T3 where there is none. It makes a picture of each screen, and stops with the words on the
 * screen when the button cannot be pressed or leads nowhere. `at` runs on a step before its button is
 * pressed, by the step's title.
 */
export async function walkSetup(page, { shot, at = {}, steps = 12 }) {
  const seen = [];
  await page.locator('[data-onb-step]').waitFor({ timeout: 20_000 });
  for (let i = 0; i < steps; i++) {
    await stepIsThere(page);
    const step = await page.locator('[data-onb-step]').getAttribute('data-onb-step');
    const title = (await page.locator(`#onb-title-${step}`).innerText()).trim();
    const words = async () => (await page.locator('[data-onboarding]').innerText()).replace(/\n{2,}/g, '\n').trim();
    if (at[title]) await at[title](page);
    await pickPlan(page);
    await shot(`setup-${step}`);
    const label = async () => (await (await wayOn(page)).innerText()).replace(/\s+/g, ' ').replace(/↵/g, '').trim();
    seen.push({ step, title, button: await label(), words: await words() });
    // A step can take two presses: one that does its work, such as a scan, and one that goes on.
    for (let press = 1, now = step; now === step; press++) {
      const text = await page.locator(MAIN_BUTTON).innerText();
      try {
        if (press > 3) throw new Error('three presses');
        await (await wayOn(page)).click({ timeout: 30_000 });
        now = await page.waitForFunction(
          ([from, before, main]) => {
            const at = document.querySelector('[data-onb-step]')?.getAttribute('data-onb-step') ?? 'none';
            const next = document.querySelector(main);
            const waits = !next || next.disabled || next.getAttribute('aria-disabled') === 'true';
            return at !== from || (!waits && next.innerText !== before) ? at : null;
          },
          [step, text, MAIN_BUTTON],
          { timeout: 30_000 },
        ).then((found) => found.jsonValue());
        if (now === step) {
          // Its work is done. The step that connects T3 then goes on by itself, so give it the time to.
          await stepIsThere(page);
          now = await stepNow(page);
        }
      } catch {
        await shot(`setup-${step}-stuck`);
        throw new Error(`Step ${step}, "${title}", did not move on after "${text.trim()}". On the screen:\n${await words()}`);
      }
      if (now === step) seen.at(-1).button += `, then "${await label()}"`;
    }
    if ((await page.locator('[data-onboarding]').count()) === 0) return seen;
  }
  throw new Error(`Setup did not end after ${steps} steps.`);
}

/** Goes through setup by its main button until the step that shows `mark`. */
export async function goToStep(page, base, mark) {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-onb-step]').waitFor({ timeout: 20_000 });
  for (let i = 0; i < 8; i++) {
    await stepIsThere(page);
    if ((await page.locator(mark).count()) > 0) return;
    await (await wayOn(page)).click({ timeout: 30_000 });
  }
  throw new Error(`Setup never showed ${mark}. On the screen:\n${(await page.locator('body').innerText()).replace(/\n{2,}/g, '\n')}`);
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

/** Opens a card and answers it on the page, as a person does. */
export async function answerCard(page, base, cardId, text, { shot }) {
  await page.goto(`${base}/?view=inbox`, { waitUntil: 'domcontentloaded' });
  await page.locator(`[data-card-id="${cardId}"]`).first().click({ timeout: 15_000 });
  const field = page.locator('[data-prompt-composer] textarea').first();
  await field.click({ timeout: 15_000 });
  await field.pressSequentially(text);
  await shot('answer-typed');
  await field.press('Enter');
  await page.waitForTimeout(1500);
  await shot('answer-sent');
}
