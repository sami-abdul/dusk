#!/usr/bin/env node
/**
 * Headless Chrome smoke test for the built app, with no test dependencies.
 *
 * It boots the built server on a loopback port against synthetic fixtures only (see
 * scripts/lib/synthetic-app.mjs: a temp vault read by the real Comms collector, stand-ins for
 * the two T3 binaries, an in-memory database), then drives Chrome over CDP through the flows
 * an operator uses every day. Nothing here reads a real vault, thread or account, and the
 * run never calls /api/sync.
 *
 *   pnpm build && pnpm test:ui
 *
 * When E2E_FAILED_PICTURE names a file, a failing run puts a picture of the page there.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND, brandPageTitle } from '../packages/shared/dist/brand.js';
import { dashboardSnapshotSchema, healthResponseSchema } from '../packages/shared/dist/schemas.js';
import { answersFor, questionsMark, readQuestions, toldAnswers } from '../packages/shared/dist/t3-asks.js';
import { bootSyntheticApp, FIXTURE, longAnswerCard, openBrowser, sleep } from './lib/synthetic-app.mjs';

/** The fixture cards by fingerprint. The store issues the ids, so the run reads them once. */
const FINGERPRINT = {
  urgent: 'e2e_open_urgent',
  draft: 'e2e_open_draft',
  artifacts: 'e2e_open_artifacts',
  grant: 'e2e_open_grant',
  waiting: 'e2e_open_waiting',
};
const CARD = {};
/** The ask message each fixture card answers, as the snapshot reports it. */
const ASK = {};

const q = (value) => JSON.stringify(value);

/** True while a queue row can be pressed, which on a phone means no card lies over the queue. */
const QUEUE_ON_SCREEN = `Array.from(document.querySelectorAll('[data-queue-row]')).some((n) => {
  const box = n.getBoundingClientRect();
  return box.height > 0 && n.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
})`;

/** True when no name of a workstream wraps. */
const ONE_LINE_WORK_NAMES = `(() => {
  const names = Array.from(document.querySelectorAll('[data-work-row] .work-name')).filter((name) => name.getClientRects().length > 0);
  return names.length > 0 && names.every((name) => name.getBoundingClientRect().height < 30);
})()`;

/** One of the two workstreams that the server finds in the tracker fixtures. The other one is Accessibility, in Beta. */
const PAYMENTS = '[data-work-row][aria-label="Payments"]';
/** The names of the workstreams on the page, from top to bottom. */
const WORK_NAMES = `Array.from(document.querySelectorAll('[data-work-row]')).map((row) => row.getAttribute('aria-label')).join()`;
const CHOSEN_WORK = `document.querySelector('[data-work-row][data-work-chosen]')?.getAttribute('aria-label')`;
const FOCUSED_WORK = `document.activeElement?.closest('[data-work-row]')?.getAttribute('aria-label')`;
/** What the panel shows of the chosen one: `needs`, `pulls` or `about`. */
const WORK_PART = `document.querySelector('[data-work-panel]')?.dataset.workPart`;
/** The group that Payments stands under. */
const PAYMENTS_GROUP = `document.querySelector('${PAYMENTS}')?.closest('[data-work-group]')?.dataset.workGroup`;

async function main() {
  /** The made-up plan that reads what a person writes to an agent. Until a section gives it answers it can read nothing. */
  let readAnswer = async () => null;
  let readMaintenance = async () => ({ data: { say: '', changes: [], look: [], options: [], agent: '', opens: [] } });
  const synthetic = await bootSyntheticApp({
    createApp: {
      readAnswer: (question) => readAnswer(question),
      readMaintenance: (prompt, signal) => readMaintenance(prompt, signal),
    },
  });
  const browser = await openBrowser();
  const { cdp } = browser;
  let checks = 0;
  let flows = 0;

  const check = (condition, message) => {
    assert.ok(condition, message);
    checks += 1;
  };
  const equal = (actual, expected, message) => {
    assert.deepEqual(actual, expected, message);
    checks += 1;
  };
  const section = async (name, run) => {
    const started = Date.now();
    try {
      await run();
    } catch (err) {
      console.log(`FAILED  ${name}`);
      throw err;
    }
    flows += 1;
    console.log(`ok  ${name} (${Date.now() - started} ms)`);
  };
  /** Waits for the page to reach a state, and counts reaching it as a check. */
  const until = async (expression, label) => {
    await cdp.waitFor(expression, label);
    checks += 1;
  };

  const js = (expression) => cdp.evalJs(expression);
  const text = (selector) => js(`(document.querySelector(${q(selector)})?.innerText ?? '')`);
  const count = (selector) => js(`document.querySelectorAll(${q(selector)}).length`);
  const bodyHas = (needle) => js(`document.body.innerText.includes(${q(needle)})`);
  const waitText = (needle, label = `text "${needle}"`) => cdp.waitFor(`document.body.innerText.includes(${q(needle)})`, label);

  /** The count on a nav item's badge, read from the nav that is on screen (sidebar or phone tabs). */
  const navBadgeExpr = (view) => `(() => {
    const nav = Array.from(document.querySelectorAll('[data-nav="${view}"]')).find((n) => n.getClientRects().length > 0);
    const badge = nav?.querySelector('[data-badge-count]');
    return badge ? Number(badge.getAttribute('data-badge-count')) : 0;
  })()`;
  const navBadge = (view) => js(navBadgeExpr(view));
  const waitBadge = (view, wanted) => cdp.waitFor(`${navBadgeExpr(view)} === ${wanted}`, `${view} badge ${wanted}`);

  /** Waits until the page lists these workstreams, by name and in this order. */
  const untilWork = (names, label) => until(`${WORK_NAMES} === ${q(names)}`, label);

  const goTo = async (view) => {
    await cdp.click(`[data-nav="${view}"]`, `${view} nav`);
    await sleep(150);
  };
  const openCard = async (id) => {
    await cdp.click(`[data-queue-row][data-card-id="${id}"]`, `queue row ${id}`);
    await cdp.waitFor(`document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') === ${q(id)}`, `card ${id} open`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-card-detail] [data-chat-variant="ask"]'))`, `ask bubble of ${id}`);
  };
  /** Opens someone in Comms by the name in their row. */
  const openPerson = async (name) => {
    await js(`(Array.from(document.querySelectorAll('[data-comms-row]')).find((row) => row.innerText.includes(${q(name)}))?.click(), true)`);
    await cdp.waitFor(`document.querySelector('[data-conversation-header] h2')?.innerText === ${q(name)}`, `${name} open in Comms`);
  };
  /** Puts the only chat that is answered in Comms itself, one of WhatsApp on this Mac, into the list or takes it out. */
  const showMacChat = async (state, words = 'Line') => {
    const chat = synthetic.store.listComms().find((item) => item.contact === 'Contact A');
    const messages = Array.from({ length: 40 }, (_, i) => ({ ...chat.messages.at(-1), id: `mac-${i}`, text: `${words} ${i + 1}` }));
    synthetic.store.upsertCommsItem({ ...chat, id: 'comm_e2e_mac', contact: 'Contact Mac', conversationKey: 'whatsapp-mac:900000000001@s.whatsapp.net', messages, state });
    await browser.navigate(`${synthetic.baseUrl}/?view=comms`);
    const rows = `Array.from(document.querySelectorAll('[data-comms-row]'))`;
    await until(`${rows}.length > 0 && ${rows}.some((row) => row.innerText.includes('Contact Mac')) === ${state !== 'archived'}`, `the list with the chat of this Mac ${state}`);
  };
  /** Shows other people in Comms. A tab carries its count in the label, and switches on pointer down. */
  const showPeople = async (tab) => {
    await cdp.pointerClick(`[data-comms-title] [data-tab="${tab}"]`, `Comms tab ${tab}`);
    await cdp.waitFor(`document.querySelector('[data-comms-view]').getAttribute('data-comms-tab') === ${q(tab)}`, `Comms shows ${tab}`);
  };
  const focusOn = (selector) =>
    js(`(() => { const el = document.querySelector(${q(selector)}); if (!el) return false; el.focus(); return document.activeElement === el; })()`);
  /** Until the answer is called, the conversation of a card on a new page comes once the test lets it, as over a slow network. */
  const holdConversations = async () => {
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
      const { fetch } = window;
      const asked = new Promise((resolve) => { window.letConversationIn = resolve; });
      window.fetch = async (...request) => {
        if (String(request[0]).startsWith('/api/threads/')) await asked;
        return fetch(...request);
      };
    }` });
    return () => cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  };
  /** A person types on a phone, with the keyboard open, and the conversation of the card comes in the middle of it. */
  const typeWhileItComes = async (field, before, after) => {
    const loading = `Boolean(document.querySelector('[data-card-body] [aria-busy="true"]'))`;
    const place = () => js(`new Promise((rest) => requestAnimationFrame(() => requestAnimationFrame(() =>
      rest(Math.round(document.querySelector(${q(field)}).getBoundingClientRect().top)))))`);
    await cdp.pointerClick(field);
    await cdp.setViewport({ width: 390, height: 480, scale: 2, mobile: true });
    await until(`document.querySelector('[data-card-detail]').clientHeight <= 480`, 'the card above the keyboard');
    await cdp.type(before);
    equal(await js(loading), true, 'the conversation is not there yet');
    await js(`(window.askBefore = document.querySelector('[data-card-detail] [data-chat-variant="ask"]'), window.letConversationIn(), true)`);
    await until(`!${loading}`, 'the conversation');
    equal(await js(`(() => {
      const field = document.querySelector(${q(field)});
      const box = field.getBoundingClientRect();
      return [document.activeElement === field, document.elementFromPoint(box.left + box.width / 2, box.top + 12) === field, window.askBefore.isConnected];
    })()`), [true, true, true], `the caret stays in the field, the field on the screen, and the question is still the same one: ${field}`);
    // Neither does a picture above it that takes its room only later push it away.
    const stands = await place();
    await js(`(window.askBefore.style.paddingTop = '300px', true)`);
    equal(await place(), stands, `the field stays where it is when something above it grows: ${field}`);
    await js(`(window.askBefore.style.paddingTop = '', true)`);
    await cdp.type(after);
    await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
  };
  /** Presses Escape. A window that has just opened listens for it only once the page has come to rest. */
  const closeWindow = async () => {
    await js(`new Promise((rest) => requestIdleCallback(rest, { timeout: 2000 }))`);
    await cdp.press('Escape');
  };
  const blurActive = () => js(`(document.activeElement instanceof HTMLElement && document.activeElement.blur(), true)`);
  const requestsTo = (path) => browser.requests.filter((r) => r.path === path);
  const waitRequest = async (path, wanted = 1) => {
    for (let i = 0; i < 160 && requestsTo(path).length < wanted; i += 1) await sleep(50);
    check(requestsTo(path).length >= wanted, `expected a request to ${path}`);
  };
  /** Requests that tell the server a draft was sent to a person. Only a slide by the operator makes one. */
  const sentToPeople = () => browser.requests.filter((r) => r.path.endsWith('/confirm') && r.body?.action === 'approved_sent');
  const noOverflow = async (label) => {
    const overflow = await js(
      `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth`
    );
    check(overflow <= 0, `${label} should not scroll sideways (overflow ${overflow}px)`);
  };

  try {
    await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
    await browser.navigate(synthetic.baseUrl);
    await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'queue rendered');
    const seeded = await js(
      `fetch('/api/snapshot').then((r) => r.json()).then((s) => s.cards.map((c) => [c.fingerprint, c.id, c.askMessageId ?? null]))`
    );
    for (const [name, fingerprint] of Object.entries(FINGERPRINT)) {
      const found = seeded.find(([print]) => print === fingerprint);
      assert.ok(found, `the fixture card ${fingerprint} is in the snapshot`);
      [, CARD[name], ASK[name]] = found;
    }

    // ── 0. The brand reaches the page, and the API matches the shared contracts ──
    await section('brand and shared contracts', async () => {
      equal(await js(`document.title`), brandPageTitle(FIXTURE.openCardCount), 'the tab shows the product name and the open count');
      check((await js(`document.querySelector('[data-brand-logo]').parentElement.parentElement.innerText`)).includes(BRAND.name), 'the logo stands beside the product name');
      equal(await js(`fetch('/manifest.json').then((r) => r.json()).then((m) => m.name)`), BRAND.name, 'the install name');
      // A field the schema does not know is dropped by parse, so equality proves that none is missing.
      const snapshot = await js(`fetch('/api/snapshot').then((r) => r.json())`);
      const withoutWorkspaces = (value) => ({ ...value, workspaces: [] }); // They carry routing patterns, which the schema drops.
      equal(withoutWorkspaces(dashboardSnapshotSchema.parse(snapshot)), withoutWorkspaces(snapshot), 'every field of a snapshot is in the shared schema');
      const health = await js(`fetch('/api/health').then((r) => r.json())`);
      equal(healthResponseSchema.parse(health), health, 'every field of the health answer is in the shared schema');
    });

    // ── 1. Soft Light by default, Velvet Charcoal on the toggle, remembered across a reload ──
    await section('theme: light default, dark toggle, remembered', async () => {
      const themeColor = `document.querySelector('meta[name="theme-color"]').content.toUpperCase()`;
      const tokens = (names) =>
        js(`(() => { const s = getComputedStyle(document.documentElement); return ${q(names)}.map((n) => s.getPropertyValue(n).trim().toUpperCase()); })()`);
      const palette = ['--canvas', '--rail', '--surface', '--ink', '--u-urgent', '--u-urgent-strong', '--u-high', '--u-normal'];
      const urgentBar = `getComputedStyle(document.querySelector('[data-queue-row][data-urgency="urgent"] [data-signal-bars] [data-lit]')).backgroundColor`;

      equal(await js(`document.documentElement.classList.contains('dark')`), false, 'the default theme is light');
      equal(await js(themeColor), '#F7F5F0', 'light theme-color');
      equal(await tokens(palette), ['#F7F5F0', '#F6F5F2', '#FEFEFE', '#12182A', '#EE6018', '#D93848', '#D97706', '#4E6FA8'], 'Soft Light tokens');
      equal(await js(urgentBar), 'rgb(238, 96, 24)', 'the urgent meter is drawn in the urgent colour');
      check((await js(`getComputedStyle(document.body).fontFamily`)).includes('Geist'), 'the UI face is Geist');
      equal(await js(`getComputedStyle(document.documentElement).fontSize`), '16px', 'the root keeps the 16px the components are sized against');

      // The shell: a fog sidebar with search on top and calm rows, around an inset rounded surface
      const shell = await js(`(() => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, height: r.height }; };
        const surface = document.querySelector('[data-workspace-surface]');
        const style = getComputedStyle(surface);
        const nav = document.querySelector('[data-sidebar] [data-nav="inbox"]');
        return {
          shell: Boolean(document.querySelector('.ha-shell')),
          search: box(document.querySelector('[data-sidebar] [data-open-palette]')),
          searchText: document.querySelector('[data-sidebar] [data-open-palette]').innerText.replace(/\s+/g, ' '),
          nav: box(nav),
          badge: box(nav.querySelector('[data-badge-count]')),
          surface: box(surface),
          radius: parseFloat(style.borderTopLeftRadius),
          border: style.borderTopWidth,
          window: { width: window.innerWidth, height: window.innerHeight },
        };
      })()`);
      check(shell.shell, 'the inset shell renders');
      check(shell.search.bottom <= shell.nav.top, 'search sits above the destinations');
      check(shell.searchText.includes('Search') && shell.searchText.includes('K'), 'search shows its shortcut');
      equal(Math.round(shell.nav.height), 30, 'a sidebar row is 30px');
      check(shell.badge.right > shell.nav.right - 16, 'the counter sits at the right end of its row');
      check(shell.radius >= 16 && shell.border === '1px', 'the main surface is a rounded, hairlined panel');
      check(
        shell.surface.top > 0 && shell.surface.right < shell.window.width && shell.surface.bottom < shell.window.height,
        'the main surface is inset from the window edge'
      );

      await cdp.click('[data-theme-toggle]', 'theme toggle');
      await until(`document.documentElement.classList.contains('dark')`, 'dark theme on');
      equal(await js(themeColor), '#1A1C1F', 'dark theme-color');
      equal(await tokens(palette), ['#1A1C1F', '#202226', '#24262A', '#EDEEF0', '#FF6B4A', '#FF6E7F', '#F0A84B', '#7FA6E0'], 'Velvet Charcoal tokens');
      equal(await js(urgentBar), 'rgb(255, 107, 74)', 'the urgent meter follows the dark theme');

      await browser.navigate(synthetic.baseUrl);
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'queue after reload');
      equal(await js(`document.documentElement.classList.contains('dark')`), true, 'the dark choice survives a reload');
      equal(await js(themeColor), '#1A1C1F', 'dark theme-color after reload');

      await cdp.click('[data-theme-toggle]', 'theme toggle');
      await until(`!document.documentElement.classList.contains('dark')`, 'light theme back');
      equal(await js(themeColor), '#F7F5F0', 'light theme-color restored');
    });

    // ── 2. The Comms badge counts people waiting on the operator, and nothing else ──
    await section('comms badge: only people waiting on a reply', async () => {
      const snapshot = await js(`fetch('/api/snapshot').then((r) => r.json())`);
      const serverCounts = snapshot.counts.commsActionableByWorkspace;
      equal(serverCounts, { 'ws-alpha': 2, 'ws-beta': 1 }, 'server count per workspace');
      const byReason = {};
      for (const item of snapshot.comms) {
        const key = item.direction === 'inbound' && item.state === 'needs_reply' ? 'needs_reply' : (item.waitReason ?? `${item.direction}:${item.state}`);
        byReason[key] = (byReason[key] ?? 0) + 1;
      }
      equal(byReason.needs_reply, 3, 'three conversations need a reply');
      check(byReason.automated >= 3, 'bot, newsletter and no-reply mail are marked automated');
      check(byReason.acknowledged >= 1, 'a closing thanks is marked acknowledged');
      check(byReason.call >= 1, 'a call record is marked as a call');
      check(
        snapshot.comms.some((c) => c.direction === 'waiting_external'),
        'a conversation the operator answered last is waiting on them'
      );
      equal(
        snapshot.comms.filter((c) => c.contact === 'Partner One' && c.state === 'needs_reply').length,
        1,
        'two captures of one email make one row'
      );

      equal(await navBadge('comms'), 3, 'Comms badge');
      await goTo('comms');
      await cdp.waitFor(`document.querySelectorAll('[data-comms-row]').length >= 1`, 'comms rows');
      equal(await js(`document.querySelector('[data-comms-view]').getAttribute('data-comms-tab')`), 'waiting_on_you', 'Comms opens on Waiting on you');
      const rows = await js(
        `Array.from(document.querySelectorAll('[data-comms-row]')).map((row) => ({ attention: row.getAttribute('data-attention'), text: row.innerText }))`
      );
      equal(rows.length, 3, 'the default tab lists exactly the people the badge counts');
      check(rows.every((row) => row.attention === 'waiting_on_you' && row.text.includes('Your turn')), 'every default row says that it is the operator\'s turn');
      for (const contact of ['Contact A', 'Partner One', 'Client Tech']) {
        check(rows.some((row) => row.text.includes(contact)), `${contact} is waiting`);
      }
      for (const quiet of ['Tracker', 'Vendor News', 'Billing', 'Contact B', 'Contact D', 'Contact E', 'Partner Weekly Sync']) {
        check(!rows.some((row) => row.text.includes(quiet)), `${quiet} does not count as waiting`);
      }
      equal(
        Number(await js(`document.querySelector('[data-waiting-count]')?.getAttribute('data-waiting-count')`)),
        3,
        'the count beside the title matches the badge'
      );

      // The All tab still lists the quiet ones. The line above their messages says why nobody waits.
      await showPeople('all');
      await cdp.waitFor(`document.querySelectorAll('[data-comms-row]').length > 3`, 'all rows');
      for (const [contact, turn, line] of [
        ['Tracker', 'none', 'An automated message came'],
        ['Contact B', 'none', 'Contact closed it with thanks'],
        ['Contact D', 'them', 'Their turn. You wrote'],
        ['Partner Weekly Sync', 'none', 'A call took place'],
      ]) {
        await openPerson(contact);
        equal(await js(`document.querySelector('[data-standing]').getAttribute('data-standing')`), turn, `whose turn it is with ${contact}`);
        check((await text('[data-standing]')).includes(line), `the line above the messages of ${contact} says "${line}"`);
      }
      check(!(await text('[data-comms-list]')).includes('Contact E'), 'someone whose conversation is archived stays out of All');
      equal(await navBadge('comms'), 3, 'the badge is unchanged on the All tab');

      // The filter by group: the badge and the default tab move together.
      await showPeople('waiting_on_you');
      equal(await js(`document.querySelector('[data-sidebar] [role="radiogroup"]').getAttribute('aria-label')`), 'Groups', 'the menu calls them groups');
      await cdp.click('[data-workspace="ws-alpha"]', 'the group Alpha');
      await waitBadge('comms', 2);
      await cdp.waitFor(`document.querySelectorAll('[data-comms-row]').length === 2`, 'two Alpha rows');
      equal(await navBadge('inbox'), 4, 'Alpha has four open cards');
      await cdp.click('[data-workspace="ws-beta"]', 'the group Beta');
      await waitBadge('comms', 1);
      await cdp.waitFor(`document.querySelectorAll('[data-comms-row]').length === 1`, 'one Beta row');
      check((await text('[data-comms-row]')).includes('Client Tech'), 'the teammate thread sits in Beta');
      equal(await navBadge('inbox'), 1, 'Beta has one open card');
      await cdp.click('[data-workspace="all"]', 'all groups');
      await waitBadge('comms', 3);
    });

    // ── 3. Three columns: the people, the conversation like a chat, and the panel about the person ──
    await section('comms: chat bubbles with day pills, drafts never sent by the app', async () => {
      await openPerson('Contact A');
      await cdp.waitFor(`document.querySelectorAll('[data-comms-detail] [data-chat-row]').length >= 5`, 'chat bubbles');
      const sides = await js(`Array.from(document.querySelectorAll('[data-comms-detail] [data-chat-row]')).map((row) => {
        const bubble = row.querySelector('[data-chat-bubble]').getBoundingClientRect();
        return { side: row.getAttribute('data-chat-side'), mid: bubble.left + bubble.width / 2 };
      })`);
      const inbound = sides.filter((s) => s.side === 'in');
      const outbound = sides.filter((s) => s.side === 'out');
      check(inbound.length >= 3 && outbound.length >= 2, 'both sides of the conversation show');
      check(
        Math.max(...inbound.map((s) => s.mid)) < Math.min(...outbound.map((s) => s.mid)),
        'their messages sit left and the operator sits right'
      );
      check((await count('[data-comms-detail] [data-date-pill]')) >= 2, 'day pills separate the days');
      check((await text('[data-standing]')).startsWith('Your turn.'), 'the line above the messages says whose turn it is');
      const fromEnd = () =>
        js(`(() => {
          const view = document.querySelector('[data-comms-detail] [role="region"]');
          return view.scrollHeight - view.scrollTop - view.clientHeight;
        })()`);
      check((await fromEnd()) <= 2, 'the conversation opens at its newest message');
      equal(await count('[data-comms-dock] textarea'), 0, 'a chat from a log has no field that sends to a person');
      check((await text('[data-comms-dock]')).includes('in WhatsApp'), 'and the line below it says where to answer');

      // The panel names what is open, and a point leads to its message.
      await until(`Boolean(document.querySelector('[data-about-column] [data-about-state="ready"]'))`, 'the server answers for the panel');
      check((await text('[data-about-column]')).includes('About Contact'), 'the panel says who it is about');
      const point = await js(`(() => {
        const row = document.querySelector('[data-about-column] [data-about-point="you"]');
        return { message: row.getAttribute('data-message'), text: row.innerText };
      })()`);
      check(point.text.includes('launch to Thursday') || point.text.includes('export button'), 'the panel lists what waits on the operator');
      await cdp.click('[data-about-column] [data-about-point="you"]', 'a point in the panel');
      await until(
        `[...document.querySelectorAll('[data-message-id]')].some((row) => row.dataset.messageId === ${q(point.message)} && row.getClientRects().length > 0)`,
        'the message the point came from'
      );

      // J and K walk through the people, and a field keeps its letters.
      const openRow = `[...document.querySelectorAll('[data-comms-row]')].findIndex((row) => row.getAttribute('aria-current') === 'true')`;
      await cdp.click('[data-comms-row]', 'the first person');
      await until(`${openRow} === 0`, 'the first person is open');
      await cdp.press('j');
      await until(`${openRow} === 1`, 'J opens the next person');
      await cdp.press('k');
      await until(`${openRow} === 0`, 'K goes back');

      // A narrower window folds the panel into a button. The keyboard goes in, and back to where it was.
      await cdp.setViewport({ width: 1100, height: 760, scale: 1 });
      await until(`!document.querySelector('[data-about-column]') && Boolean(document.querySelector('[data-open-about]'))`, 'the panel folds into a button');
      check(await focusOn('[data-open-about]'), 'the button takes the focus');
      await cdp.press('Enter');
      await until(`Boolean(document.activeElement.closest('[data-about-layer]'))`, 'Enter opens the panel and moves the focus into it');
      await cdp.press('Escape');
      await until(`!document.querySelector('[data-about-layer]')`, 'Escape closes it');
      check(await js(`document.activeElement.hasAttribute('data-open-about')`), 'and the focus is back on its button');
      await blurActive();
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await until(`Boolean(document.querySelector('[data-about-column]'))`, 'on a wide window the panel is a column again');

      // A WhatsApp chat of this Mac: the reply is written here, and WhatsApp sends it.
      await showMacChat('needs_reply');
      await openPerson('Contact Mac');
      await until(`Boolean(document.querySelector('[data-comms-dock] [data-whatsapp-reply]'))`, 'a WhatsApp chat of this Mac offers a reply in WhatsApp');
      equal(await count('[data-comms-dock] [role="slider"]'), 0, 'nothing on the page itself sends it');
      check((await fromEnd()) <= 2, 'a long conversation opens at its newest message');
      check(await focusOn('[data-comms-dock] [data-composer-field]'), 'the reply takes the caret');
      await cdp.type('On');
      await sleep(300);
      check((await fromEnd()) <= 2, 'the newest message stays in view while the operator types');
      await cdp.press('Backspace');
      await cdp.press('Backspace');
      await until(`document.querySelector('[data-comms-dock] [data-composer-field]').value === ''`, 'the reply is empty again');
      await blurActive();
      await showMacChat('archived');

      // Drafts: only the draft that has no card in Needs you. The other one is handled there.
      await showPeople('drafts');
      await cdp.waitFor(`document.querySelectorAll('[data-comms-row]').length === 1`, 'one draft outside Needs you');
      equal(await js(`document.querySelector('[data-comms-row]').getAttribute('data-attention')`), 'draft', 'Drafts lists the person whose draft has no card');
      check((await text('[data-comms-row]')).includes('Not sent:'), 'the row says the draft is not sent');
      await cdp.waitFor(`Boolean(document.querySelector('[data-comms-dock] [data-draft-confirm]'))`, 'the draft in the composer');
      equal(await js(`document.querySelector('[data-comms-detail]').getAttribute('data-comms-id')`), FIXTURE.looseDraftId, 'the draft with no card is open');
      check((await text('[data-comms-detail]')).includes('The draft below starts the conversation'), 'a draft without messages says what it is');
      check(await js(`Boolean(document.querySelector('[data-comms-dock] [role="slider"]'))`), 'a draft is confirmed by sliding, after sending it by hand');
      await sleep(1500);
      equal(await count('[data-comms-dock] [data-draft-confirm]'), 1, 'the dock shows one confirm bar, also after updates');
      check(await js(`Boolean(document.querySelector('[data-comms-dock] [data-copy-draft]'))`), 'the draft can be copied');

      // Asking for a change talks to the agent thread, never to the person.
      if (!(await js(`Boolean(document.querySelector('[data-revision-composer] textarea'))`))) {
        await cdp.click('[data-ask-changes]', 'Ask for changes');
      }
      await until(`Boolean(document.querySelector('[data-revision-composer] textarea'))`, 'the note to the agent');
      check(await focusOn('[data-revision-composer] textarea'), 'the note takes focus');
      await cdp.type('Make it one line shorter.');
      await cdp.waitFor(`document.querySelector('[data-revision-composer] textarea').value === 'Make it one line shorter.'`, 'note typed');
      await cdp.press('Enter');
      const revisionPath = `/api/comms/${FIXTURE.looseDraftId}/confirm`;
      await waitRequest(revisionPath);
      const revisionReqs = requestsTo(revisionPath);
      equal(
        revisionReqs.map((r) => ({ action: r.body?.action, revisionNote: r.body?.revisionNote })),
        [{ action: 'request_revision', revisionNote: 'Make it one line shorter.' }],
        'the revision request names the note'
      );
      check(
        typeof revisionReqs[0]?.body?.expectedBodyHash === 'string' &&
          revisionReqs[0].body.expectedBodyHash.length >= 64 &&
          typeof revisionReqs[0]?.body?.clientRequestId === 'string' &&
          revisionReqs[0].body.clientRequestId.length > 0,
        'the revision request binds expectedBodyHash and clientRequestId'
      );
      await until(`(document.querySelector('[data-revision-composer] textarea')?.value ?? '') === ''`, 'the note is gone once it was sent');
      equal(
        synthetic.sentMessages().map((m) => [m.threadId, m.text]),
        [[FIXTURE.looseDraftThreadId, 'Revise the draft for Contact C: Make it one line shorter.\n\n'
          + 'This is about your Email draft that reads "Hi Contact C, the invoice export is fixed. You can download last month again from the billing page.".']],
        'the revision went to the agent thread, and names its draft'
      );
      equal(sentToPeople().length, 0, 'no draft was marked sent on the operator\'s behalf');

      await showPeople('all');
      const elsewhere = `[...document.querySelectorAll('[data-comms-row]')].find((row) => row.innerText.includes('In Needs you'))`;
      check((await js(`${elsewhere}?.innerText ?? ''`)).includes('Partner One'), 'a draft with an open card points at Needs you');
      await js(`(${elsewhere}.click(), true)`);
      await until(`document.querySelector('[data-comms-detail]').getAttribute('data-comms-id') === ${q(FIXTURE.cardDraftId)}`, 'and opens here too');
      await until(`Boolean(document.querySelector('[data-comms-dock] [data-draft-confirm]'))`, 'to be read');
      await showPeople('waiting_on_you');
    });

    // ── 4. Queue: sections, status tabs, batch select with undo ──
    await section('queue: urgency sections, Later and Closed, batch done with undo', async () => {
      await goTo('inbox');
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'open queue');
      equal(await navBadge('inbox'), FIXTURE.openCardCount, 'Needs you badge');
      equal(
        await js(`Array.from(document.querySelectorAll('[data-queue-section]')).map((s) => s.getAttribute('data-queue-section'))`),
        ['overdue', 'today'],
        'the queue groups open cards by when the person is needed'
      );
      equal(await js(`document.querySelector('[data-queue-row]').getAttribute('data-card-id')`), CARD.urgent, 'the urgent card leads');
      equal(await js(`document.querySelector('[data-queue-row]').getAttribute('data-urgency')`), 'urgent', 'its urgency is marked');
      const bars = await js(`(() => {
        const read = (id) => {
          const meter = document.querySelector('[data-queue-row][data-card-id="' + id + '"] [data-signal-bars]');
          return meter ? Number(meter.getAttribute('data-signal-bars')) : null;
        };
        return [read(${q(CARD.urgent)}), read(${q(CARD.draft)}), read(${q(CARD.artifacts)}), read(${q(CARD.waiting)})];
      })()`);
      equal(bars, [4, 3, 2, 1], 'the signal meter lights 4, 3, 2 and 1 bars');

      await cdp.selectTab('Later', '[data-inbox-queue]');
      await waitText('Revisit benchmark threshold tomorrow', 'snoozed card');
      // The tabs focus themselves from script on mouse down. After a key press the browser calls
      // that focus visible, so a clicked tab used to keep the ring meant for keyboard focus.
      const tabRing = `(() => {
        const ring = document.querySelector('[data-inbox-queue] [role="tablist"] > [class*="--focus-ring"]');
        return Boolean(ring) && getComputedStyle(ring).display !== 'none';
      })()`;
      await cdp.press('ArrowRight');
      await until(tabRing, 'a tab reached with the arrow keys shows its focus ring');
      await cdp.selectTab('Closed', '[data-inbox-queue]');
      await waitText('Completed staging verification', 'done card');
      check(!(await js(tabRing)), 'a tab clicked with the mouse keeps no focus ring');
      // A row with a plate in it draws its ring on a layer of its own, because the plate would cover the row's.
      const ringOf = (layer) => `(() => {
        const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement, ${q(layer)});
        return outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2;
      })()`;
      await js(`(document.querySelector('[data-nav="workstreams"]').focus(), true)`);
      await cdp.press('Tab', { shift: true });
      equal(await js(`[document.activeElement.dataset.nav, ${ringOf('::after')}]`), ['inbox', true], 'the open entry of the side bar shows its ring when Tab comes to it');
      for (const [sel, layer] of [['[data-queue-row]', '::after'], ['[data-workspace]', '']]) {
        await js(`(document.querySelector('${sel}').focus(), true)`);
        check(await js(ringOf(layer)), `${sel} shows its ring`);
      }
      await blurActive();
      await cdp.selectTab('Open', '[data-inbox-queue]');
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'open queue again');

      await cdp.click('[data-select-toggle]', 'Select');
      await cdp.waitFor(`Boolean(document.querySelector('[data-batch-bar]'))`, 'batch bar');
      await cdp.clickText(`Select all (${FIXTURE.openCardCount})`, '[data-batch-bar]');
      await cdp.waitFor(`document.querySelector('[data-selected-count]').innerText.includes('${FIXTURE.openCardCount} selected')`, 'all selected');
      await cdp.clickText('Close', '[data-batch-bar]');
      await waitBadge('inbox', 0);
      check(requestsTo('/api/cards/batch-status').length === 1, 'one batch request marks them done');
      await waitText('Undo', 'undo offer');
      await until(`(() => {
        const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
        const notice = box('[data-glass-toast]');
        const foot = box('[data-sidebar] [data-onb-phone-pill]') ?? box('[data-sidebar] [aria-label="Recent activity"]');
        return notice.right <= box('[data-inbox-queue]').left && notice.bottom <= foot.top;
      })()`, 'the notice stands in the sidebar and covers nothing at its foot');
      await cdp.clickText('Undo');
      await waitBadge('inbox', FIXTURE.openCardCount);
      check(requestsTo('/api/cards/batch-restore').length === 1, 'undo restores the batch');
      if (await js(`Boolean(document.querySelector('[data-batch-bar]'))`)) await cdp.click('[data-select-toggle]', 'leave Select');
      await cdp.waitFor(`!document.querySelector('[data-batch-bar]')`, 'Select mode left');
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'queue restored');
    });

    await section('queue: the next card opens after Done, and a tab or a reload keeps the place', async () => {
      const ids = await js(`[...document.querySelectorAll('[data-queue-row]')].map((n) => n.getAttribute('data-card-id'))`);
      const heights = `[...document.querySelectorAll('[data-queue-row]')].map((n) => n.getBoundingClientRect().height)`;
      const isOpen = (id) => `(() => {
        const row = document.querySelector('[data-queue-row][aria-current="true"]');
        const list = row?.closest('[role="tabpanel"]').getBoundingClientRect();
        const box = row?.getBoundingClientRect();
        return row?.getAttribute('data-card-id') === ${q(id)} && box.top >= list.top && box.bottom <= list.bottom &&
          document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') === ${q(id)};
      })()`;
      // A short window: only the first rows fit, so the row of the open card has to be brought into view.
      await cdp.setViewport({ width: 1100, height: 420, scale: 1 });
      await openCard(ids[0]);
      const before = await js(heights);
      await openCard(ids[2]);
      equal(await js(heights), before, 'the open row is as high as the others');
      await cdp.press('e');
      await until(isOpen(ids[3]), 'the next card in the list opens after Done, with its row in view');
      await waitText('Undo', 'undo offer');
      await until(`(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        return box('[data-sidebar-rows]').bottom <= box('[data-glass-toast]').top && box('[data-sidebar] [aria-label="Recent activity"]').bottom <= innerHeight;
      })()`, 'the notice covers no row of the sidebar, and its foot stays in view');
      await cdp.press('z');
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'queue restored');
      await until(isOpen(ids[2]), 'Z takes Done back and opens the card, with its row in view');
      await cdp.selectTab('Closed', '[data-inbox-queue]');
      await waitText('Completed staging verification', 'done card');
      await cdp.selectTab('Open', '[data-inbox-queue]');
      await until(isOpen(ids[2]), 'Open comes back with the same card');
      await browser.navigate(synthetic.baseUrl);
      await until(isOpen(ids[2]), 'a reload comes back to the same card');
      // As when the bar for a T3 that is not connected comes in above the list.
      await cdp.setViewport({ width: 1100, height: 370, scale: 1 });
      await until(isOpen(ids[2]), 'its row stays in view when the list loses room');
      await cdp.setViewport({ width: 1100, height: 420, scale: 1 });
      // A menu fades out with the focus still in it, and the very next key is for the page again.
      await cdp.press('p');
      await cdp.waitFor(`document.querySelector('[role="menu"]')?.contains(document.activeElement)`, 'the menu of P with the focus');
      await cdp.press('Escape');
      await cdp.press('j');
      await until(isOpen(ids[3]), 'J opens the next card while the menu of P fades out');
      await cdp.press('k');
      await until(isOpen(ids[2]), 'and K the card before it');
      // Once it is gone it gives the focus back to its button, but not out of a reply that has it by then.
      await cdp.press('p');
      await cdp.waitFor(`document.querySelector('[role="menu"]')?.contains(document.activeElement)`, 'the menu of P with the focus again');
      await cdp.press('Escape');
      await cdp.press('r');
      await cdp.waitFor(`!document.querySelector('[role="menu"]')`, 'the menu of P gone');
      await sleep(50);
      equal(await js(`document.activeElement.tagName`), 'TEXTAREA', 'the caret stays in the reply that R chose while the menu of P faded out');
      await cdp.press('Escape');
      // Every action has a notice of its own. Together they fit a low window, and Z goes from the last to the first.
      await cdp.setViewport({ width: 1280, height: 640, scale: 1 });
      for (const gone of [1, 2, 3]) {
        await cdp.press('e');
        await waitBadge('inbox', FIXTURE.openCardCount - gone);
      }
      await cdp.click('[data-glass-toast][data-front]', 'the pile of notices');
      await until(`document.querySelector('[data-listed] [aria-label="Show less"]')?.getBoundingClientRect().top >= 0`, 'an opened pile of notices stays in the window, with its buttons');
      for (const gone of [2, 1, 0]) {
        await cdp.press('z');
        await waitBadge('inbox', FIXTURE.openCardCount - gone);
      }
      await until(isOpen(ids[2]), 'Z has brought back the first of the three last');
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
    });

    await section('reload: missing attachments stay visible above four decisions and quota stays quiet', async () => {
      await cdp.setViewport({ width: 1376, height: 836, scale: 1 });
      const reminder = { askMessageId: ASK.urgent, attachments: [{ name: 'rehearsal.csv', status: 'ready' }] };
      await js(`sessionStorage.setItem(${q('ci.staged.' + CARD.urgent)}, ${q(JSON.stringify(reminder))})`);
      await browser.navigate(synthetic.baseUrl);
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'queue after attachment reload');
      await openCard(CARD.urgent);
      await until(`document.querySelectorAll('[data-decision-row]').length === 4 && !!document.querySelector('[data-missing-attachments]')`, 'restored missing file');
      check(await js(`(() => {
        const banner = document.querySelector('[data-missing-attachments]');
        const rect = banner.getBoundingClientRect();
        const dock = document.querySelector('[data-detail-dock]');
        return rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight &&
          rect.bottom <= dock.getBoundingClientRect().top &&
          banner.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      })()`), 'the warning is visible without scrolling, outside the dock');
      check((await text('[data-missing-attachments]')).includes('rehearsal.csv'), 'the warning names the missing file');
      equal(await count('[data-edge-banner="limited"]'), 0, 'quota exhaustion has no card banner');
      check(!(await text('[data-card-detail]')).includes('Usage limit reached'), 'the exhausted provider stays quiet');
      await cdp.click('[data-missing-attachments] button', 'Remove missing files');
      await until(`!document.querySelector('[data-missing-attachments]')`, 'warning cleared by removal');
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
    });

    // ── 5. A card: three rows, the ask open in full, the reply field always there ──
    await section('card: ask always expanded, composer always visible', async () => {
      await openCard(CARD.urgent);
      await cdp.waitFor(`document.querySelectorAll('[data-card-detail] [data-chat-row]').length >= 4`, 'thread history');
      const ask = '[data-card-detail] [data-chat-variant="ask"]';
      const askText = await text(ask);
      check(askText.includes('The cutover is ready for tonight'), 'the ask shows its opening line');
      check(askText.includes('on production'), 'the ask shows its last line');
      check(!askText.includes('Needs operator:') && !/\bNEEDS YOU\b/.test(askText), 'the closing status block is not repeated in the bubble');
      equal(await js(`document.querySelector(${q(ask)}).getAttribute('data-message-id')`), FIXTURE.cutoverAskId, 'the ask is matched by its message id');
      equal(await js(`document.querySelector(${q(`${ask} ol`)})?.getAttribute('start')`), '3', 'an ordered list keeps its numbering');
      check((await js(`Array.from(document.querySelectorAll(${q(`${ask} code`)})).map((n) => n.textContent)`)).includes('pnpm migrate'), 'inline code renders');
      check(await js(`Boolean(document.querySelector(${q(`${ask} [data-md-table]`)}))`), 'a Markdown table renders as a table');
      equal(await js(`document.querySelectorAll(${q(`${ask} [data-folded]`)}).length`), 0, 'the ask is never folded');
      const detailText = await text('[data-card-detail]');
      for (const gone of ['Expand full message', 'Ask message', 'Thread timeline', 'Write reply', 'Show more']) {
        check(!detailText.includes(gone), `the old "${gone}" control is gone`);
      }

      const layout = await js(`(() => {
        const rect = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
        const detail = document.querySelector('[data-card-detail]');
        const viewport = detail.querySelector('[role="region"]');
        const askRow = detail.querySelector('[data-chat-variant="ask"]');
        return {
          header: rect(detail.querySelector('header')),
          viewport: rect(viewport),
          dock: rect(detail.querySelector('[data-detail-dock]')),
          ask: rect(askRow),
          composer: rect(detail.querySelector('[data-prompt-composer] textarea')),
          focused: document.activeElement?.tagName ?? null,
          floating: Array.from(detail.querySelectorAll('[data-detail-dock]')).some((el) => ['fixed', 'absolute'].includes(getComputedStyle(el).position)),
        };
      })()`);
      equal(Math.round(layout.header.height), 48, 'the header row is 48px');
      check(layout.header.bottom <= layout.viewport.top + 1, 'the conversation starts under the header');
      check(layout.viewport.bottom <= layout.dock.top + 1, 'the dock sits under the conversation, not over it');
      equal(layout.floating, false, 'the dock is in the layout, not floating');
      check(layout.ask.top >= layout.viewport.top - 1 && layout.ask.top < layout.viewport.bottom, 'the ask is on screen when the card opens');
      check(layout.composer.height > 0, 'the reply field is visible without a click');
      check(layout.focused !== 'TEXTAREA', 'the reply field does not take focus by itself');
      check(await js(`Boolean(document.querySelector('[data-card-detail] [data-date-pill]'))`), 'the thread has day pills');
      check(
        await js(`['in', 'out'].every((side) => document.querySelector('[data-card-detail] [data-chat-row][data-chat-side="' + side + '"]'))`),
        'the thread shows the agent on the left and the operator on the right'
      );
      for (const action of ['done', 'snooze', 'priority', 'hide']) {
        check(await js(`Boolean(document.querySelector('[data-card-detail] header [data-action="${action}"]'))`), `the header offers ${action}`);
      }
      check((await text('[data-model-pill]')).includes('claude-opus-5-5'), 'the model pill shows the thread model');
      check((await text('[data-lane-pill]')).includes('max lane'), 'the lane pill shows the thread lane');

      await cdp.press('r');
      await until(`document.activeElement === document.querySelector('[data-prompt-composer] textarea')`, 'R focuses the reply');
      await cdp.press('Escape');
      await until(`document.activeElement !== document.querySelector('[data-prompt-composer] textarea')`, 'Escape leaves the reply');

      // The header menus come from the glass group and stay open until dismissed.
      await cdp.pointerClick('[data-action="snooze"]', 'Snooze');
      await cdp.waitFor(`Boolean(document.querySelector('[role="menu"]'))`, 'snooze menu');
      await sleep(400);
      const snoozeItems = await text('[role="menu"]');
      for (const label of ['In 1 hour', 'In 4 hours', 'Tomorrow 09:00', 'In 24 hours']) {
        check(snoozeItems.includes(label), `snooze offers "${label}"`);
      }
      await cdp.press('Escape');
      await cdp.waitFor(`!document.querySelector('[role="menu"]')`, 'snooze menu closed');
    });

    // ── 6. Decisions: exact defaults, a choice per item, one message to the agent ──
    await section('decisions: defaults shown, per-item choices, sent through /decide', async () => {
      const row = (index) => `[data-decision-row][data-index="${index}"]`;
      equal(Number(await js(`document.querySelector('[data-decision-panel]').getAttribute('data-open-count')`)), 4, 'four open decisions');
      const rows = await js(`Array.from(document.querySelectorAll('[data-decision-row]')).map((el) => ({
        // The row names its number for screen readers ahead of the ask
        ask: el.querySelector('[data-decision-ask]').innerText.replace(/^Question \\d+:\\s*/, '').trim(),
        proposal: el.querySelector('[data-decision-default]').innerText.trim(),
        choices: Array.from(el.querySelectorAll('[data-choice-button]')).map((b) => b.getAttribute('data-choice-button')),
        labels: Array.from(el.querySelectorAll('[data-choice-button]')).map((b) => b.innerText.trim()),
        notNow: el.querySelector('[data-choice-button="hold"]')?.title,
      }))`);
      equal(rows.map((r) => r.ask), [
        'Approve prod-db-cutover before 18:00 PKT',
        'Pick the maintenance banner wording',
        'Keep the old replica after the cutover?',
        'Who is on call during the window?',
      ], 'each row carries the exact ask');
      check(rows[0].proposal.startsWith('Agent will, once you approve: Run the production cutover at 22:00 PKT'), 'an irreversible default waits for approval');
      check(rows[1].proposal.startsWith('Agent will: Show "Scheduled maintenance, back by 22:30 PKT"'), 'a safe default is quoted exactly');
      check(rows[2].proposal.startsWith('Agent will: Keep it for 7 days, then review retention'), 'the third default is quoted exactly');
      equal(rows[3].proposal, 'The agent waits for your answer.', 'an item with no default says so');
      equal(rows.map((r) => r.choices), [
        ['approve', 'done', 'override', 'hold'],
        ['default', 'override', 'hold'],
        ['default', 'override', 'hold'],
        ['override', 'hold'],
      ], 'each row offers the choices that fit it');
      equal(rows.map((r) => r.labels), [
        ['Approve default', 'Done', 'Something else', 'Not now'],
        ['Approve default', 'Something else', 'Not now'],
        ['Approve default', 'Something else', 'Not now'],
        ['Answer', 'Not now'],
      ], 'and says what each does');
      for (const r of rows) equal(r.notNow, 'Asks until when. It stays open here, and the agent is told not to act on it yet.', '"Not now" says what it leads to');
      equal(requestsTo(`/api/cards/${CARD.urgent}/decide`).length, 0, 'no decisions sent on open');

      check((await text('[data-safe-defaults]')).includes('Approve all defaults'), 'safe defaults are offered together');
      await cdp.click('[data-safe-defaults]', 'Approve all defaults');
      await until(`document.querySelector(${q(row(1))}).getAttribute('data-choice') === 'default' && document.querySelector(${q(row(2))}).getAttribute('data-choice') === 'default'`, 'safe defaults chosen');
      equal(await js(`document.querySelector(${q(row(0))}).getAttribute('data-choice')`), 'none', 'the irreversible item is not chosen for the operator');

      // Keyboard: 4 picks the fourth question, O opens the field for an answer in words.
      await blurActive();
      await cdp.press('4');
      await cdp.press('d');
      equal(await js(`document.querySelector(${q(row(3))}).getAttribute('data-choice')`), 'none', 'D chooses nothing on an open question');
      await cdp.press('o');
      await until(`document.activeElement === document.querySelector(${q(`${row(3)} textarea[data-decision-override]`)})`, '4 then O opens the field of the fourth question');
      await cdp.type('Contact A is on call');
      await until(`document.querySelector(${q(`${row(3)} textarea[data-decision-override]`)}).value === 'Contact A is on call'`, 'answer typed');
      await cdp.press('Escape');
      await cdp.click(`${row(0)} [data-choice-button="approve"]`, 'Approve default');
      await until(`document.querySelector(${q(row(0))}).getAttribute('data-choice') === 'approve'`, 'approve chosen');

      equal(requestsTo(`/api/cards/${CARD.urgent}/decide`).length, 0, 'staging approval never sends');
      check((await text('[data-send-summary]')).includes('Sends 4 answers'), 'the footer says what will be sent');
      await cdp.click('[data-preview-toggle]', 'preview toggle');
      await cdp.waitFor(`Boolean(document.querySelector('[data-reply-preview]'))`, 'reply preview');
      const preview = await text('[data-reply-preview]');
      for (const line of ['2. Default: Show "Scheduled maintenance, back by 22:30 PKT"', '3. Default: Keep it for 7 days, then review retention', '4. Answer: Contact A is on call']) {
        check(preview.includes(line), `the preview carries "${line}"`);
      }
      check(/1\. Approve/.test(preview), 'the preview carries the approval');
      await cdp.press('Escape');
      await cdp.waitFor(`!document.querySelector('[data-reply-preview]')`, 'preview closed');

      await cdp.click('[data-send-decisions]', 'Send answers');
      const decidePath = `/api/cards/${CARD.urgent}/decide`;
      await waitRequest(decidePath);
      const sent = requestsTo(decidePath);
      equal(sent.length, 1, 'one POST to /decide');
      const body = sent[0].body;
      equal(body.expectedAskMessageId, FIXTURE.cutoverAskId, 'the request names the ask it answers');
      equal(body.decisions.map((d) => [d.index, d.choice]), [[0, 'approve'], [1, 'default'], [2, 'default'], [3, 'override']], 'one decision per item');
      equal(body.decisions[0].expectedDefaultAction, 'Run the production cutover at 22:00 PKT', 'approval names the default it approves');
      equal(body.decisions[1].expectedDefaultAction, 'Show "Scheduled maintenance, back by 22:30 PKT"', 'a default names the action it accepts');
      equal(body.decisions[3].overrideText, 'Contact A is on call', 'the last one carries the typed answer');

      await waitBadge('inbox', FIXTURE.openCardCount - 1);
      const dispatched = synthetic.sentMessages().filter((m) => m.threadId === 'thread-e2e-1');
      equal(dispatched.length, 1, 'the card thread received one message');
      for (const line of ['Scheduled maintenance, back by 22:30 PKT', 'Keep it for 7 days', 'Contact A is on call']) {
        check(dispatched[0].text.includes(line), `the dispatched message carries "${line}"`);
      }

      // One decision, taken with the keyboard: D picks the default, Cmd+Enter sends it.
      await openCard(CARD.waiting);
      await cdp.waitFor(`Boolean(document.querySelector('[data-decision-row] [data-choice-button="default"]'))`, 'single decision');
      check((await text('[data-decision-default]')).includes('Agent will: Keep current layout'), 'the single default is shown');
      await blurActive();
      await cdp.press('d');
      await until(`document.querySelector('[data-decision-row]').getAttribute('data-choice') === 'default'`, 'D chooses the default');
      await cdp.press('Enter', { meta: true });
      const waitingPath = `/api/cards/${CARD.waiting}/decide`;
      await waitRequest(waitingPath);
      const single = requestsTo(waitingPath);
      equal(single.length, 1, 'Cmd+Enter sends the answer');
      equal(
        single[0].body.decisions.map((d) => [d.index, d.choice, d.expectedDefaultAction]),
        [[0, 'default', 'Keep current layout']],
        'the default is sent with the action it accepts'
      );
      await waitBadge('inbox', FIXTURE.openCardCount - 2);

      // A sign-in is a step of the person: they say when it is done, or not now. Its default is to wait, so that is a line and no button.
      await openCard(CARD.grant);
      equal(
        await js(`Array.from(document.querySelectorAll('[data-decision-row] [data-choice-button]')).map((b) => b.getAttribute('data-choice-button'))`),
        ['done', 'hold'],
        'a sign-in card offers "Done" and "Not now"'
      );
      check((await text('[data-decision-default]')).includes('Until you answer: none, I wait for you'), 'what happens until then is shown');
      check(await js(`Boolean(document.querySelector('[data-prompt-composer] textarea'))`), 'and it takes an answer in their own words');
    });

    // ── 7. Reply in the operator's own words ──
    await section('reply: free text goes through /reply and closes the card', async () => {
      await blurActive();
      await cdp.press('/');
      await until(`document.activeElement === document.querySelector('[data-prompt-composer] textarea')`, '/ focuses the reply');
      await cdp.type('Signed in again, carry on.');
      await cdp.waitFor(`document.querySelector('[data-prompt-composer] textarea').value === 'Signed in again, carry on.'`, 'reply typed');
      await cdp.press('Enter');
      const replyPath = `/api/cards/${CARD.grant}/reply`;
      await waitRequest(replyPath);
      const replies = requestsTo(replyPath);
      equal(replies.length, 1, 'Enter sends the reply');
      equal(replies[0].body.message, 'Signed in again, carry on.', 'the reply carries the typed words');
      equal(replies[0].body.markDone, true, 'a reply closes the card');
      await waitBadge('inbox', FIXTURE.openCardCount - 3);
      // The field went with its card. The person had sent their text, so the next key is meant for the list.
      const openRow = `document.querySelector('[data-queue-row][aria-current="true"]')?.getAttribute('data-card-id')`;
      const next = await js(openRow);
      await cdp.press('j');
      await until(`${openRow} !== ${q(next)}`, 'J opens another card right after an answer');
    });

    // ── 8. Rich content inside the ask ──
    await section('rich content: table, CSV, image with viewer, sandboxed HTML', async () => {
      await openCard(CARD.artifacts);
      const ask = '[data-card-detail] [data-chat-variant="ask"]';
      // The card opens scrolled to today's ask, which leaves yesterday's pill riding the top
      const ridingPill = '[data-card-detail] [data-date-pill-row][data-stuck]';
      await until(`Boolean(document.querySelector(${q(ridingPill)}))`, 'the card opens past an earlier day');
      equal(await js(`getComputedStyle(document.querySelector(${q(ridingPill)})).opacity`), '0', 'a card opens with no day pill sitting on a message');
      await cdp.waitFor(`Boolean(document.querySelector(${q(`${ask} [data-md-table]`)}))`, 'Markdown table');
      await cdp.waitFor(`Boolean(document.querySelector(${q(`${ask} [data-csv-table="ready"]`)}))`, 'CSV table');
      await cdp.waitFor(`Boolean(document.querySelector(${q(`${ask} [data-image-card][data-image-state="loaded"]`)}))`, 'image loaded');
      await cdp.waitFor(`Boolean(document.querySelector(${q(`${ask} iframe[data-html-frame]`)}))`, 'HTML preview');
      equal(await js(`document.querySelectorAll(${q(`${ask} [data-folded]`)}).length`), 0, 'a long ask is still shown in full');

      equal(await js(`document.querySelectorAll(${q(`${ask} [data-md-table] tbody tr`)}).length`), 3, 'the Markdown table has its three rows');
      check((await text(`${ask} [data-md-table]`)).includes('23.3%'), 'the Markdown table shows its cells');
      equal(Number(await js(`document.querySelector(${q(`${ask} [data-csv-table]`)}).getAttribute('data-csv-rows')`)), 7, 'the CSV block parses seven rows');
      equal(await js(`document.querySelectorAll(${q(`${ask} [data-csv-table] tbody tr`)}).length`), 7, 'the CSV renders as a table');
      check(await focusOn(`${ask} [data-csv-table] input`), 'the CSV table has a search field');
      await cdp.type('Fri');
      await cdp.waitFor(`document.querySelectorAll(${q(`${ask} [data-csv-table] tbody tr`)}).length === 1`, 'CSV search filters rows');
      check((await text(`${ask} [data-csv-table] tbody`)).includes('141'), 'the matching row stays');
      await blurActive();

      check((await text(`${ask} [data-image-dimensions]`)).replace(/\s+/g, ' ').includes('1200 × 640'), 'the image card shows the image size');
      await cdp.click(`${ask} [data-image-card] button`, 'image card');
      await cdp.waitFor(`Boolean(document.querySelector('[data-lightbox]'))`, 'image viewer open');
      check((await js(`document.querySelector('[data-lightbox]').getAttribute('aria-label')`)).includes('weekly-signups.png'), 'the viewer names the image');
      // The app shell does not own this dialog, so its shortcuts leave the keyboard to it.
      check(await focusOn('[data-lightbox-zoom]'), 'a button inside the viewer takes focus');
      await cdp.press('k', { meta: true });
      await cdp.press('?');
      await sleep(200);
      check(!(await js(`Boolean(document.querySelector('[aria-label="Command palette"]'))`)), 'Cmd+K does not open the palette over the viewer');
      check(!(await js(`Boolean(document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]'))`)), '? does not open the guide over the viewer');
      check(await js(`document.querySelector('[data-lightbox]').contains(document.activeElement)`), 'focus stays inside the viewer');
      await closeWindow();
      await until(`!document.querySelector('[data-lightbox]')`, 'Escape closes the viewer');

      const frame = await js(`(() => {
        const el = document.querySelector(${q(`${ask} iframe[data-html-frame]`)});
        return { sandbox: el.getAttribute('sandbox'), srcdoc: el.getAttribute('srcdoc') ?? '', src: el.getAttribute('src') };
      })()`);
      equal(frame.sandbox, '', 'the HTML preview runs in an empty sandbox');
      check(frame.srcdoc.includes('Content-Security-Policy') && frame.srcdoc.includes("script-src 'none'"), 'the preview document forbids scripts and the network');
      check(frame.srcdoc.includes('Weekly report'), 'the preview holds the fenced HTML');
      equal(frame.src, null, 'the preview loads no address');
    });

    // ── 9. A draft for a person is copied and confirmed by hand ──
    await section('draft card: edit, copy, slide to confirm, never sent by the app', async () => {
      await openCard(CARD.draft);
      await cdp.waitFor(`Boolean(document.querySelector('[data-card-detail] [data-chat-variant="draft"]'))`, 'draft bubble');
      check(await js(`Boolean(document.querySelector('[data-draft-confirm] [role="slider"]'))`), 'the draft is confirmed by a slide');
      check(await js(`Boolean(document.querySelector('[data-copy-draft]'))`), 'the draft can be copied');
      equal(await count('[data-card-detail] [data-decision-panel]'), 0, 'a draft card has no decision list');
      const askText = await text('[data-card-detail] [data-chat-variant="ask"]');
      check(askText.includes('Here is the message for you to send'), 'the ask keeps its own words');
      check(!askText.includes('confirming Thursday at 15:00'), 'the ask does not repeat the draft');
      check((await js(`document.querySelector('[data-card-detail] [data-chat-variant="draft"] textarea')?.value ?? ''`)).includes('confirming Thursday at 15:00'), 'the draft is editable in its own bubble');
      check((await text('[data-draft-confirm]')).includes('cannot send this draft'), 'the bar says the app cannot send this agent draft');
      equal(sentToPeople().length, 0, 'nothing was marked sent on the operator\'s behalf');
      equal(synthetic.sentMessages().filter((m) => m.threadId === 'thread-e2e-2').length, 0, 'opening the draft sent nothing to its thread');
    });

    // ── 10. Search, activity, shortcuts ──
    await section('overlays: palette, activity, shortcuts', async () => {
      await blurActive();
      await cdp.press('k', { meta: true });
      await cdp.waitFor(`Boolean(document.querySelector('[aria-label="Command palette"]'))`, 'palette open');
      await sleep(120);
      await cdp.type('Portal');
      await cdp.waitFor(`document.querySelector('[aria-label="Command palette"]').innerText.includes('Portal Thread')`, 'palette finds a workstream');
      await closeWindow();
      await cdp.waitFor(`!document.querySelector('[aria-label="Command palette"]')`, 'palette closed');

      await cdp.press('k', { meta: true });
      await cdp.waitFor(`Boolean(document.querySelector('[aria-label="Command palette"]'))`, 'palette open again');
      await cdp.type('staging verification');
      await until(`document.querySelector('[data-palette-result]')?.innerText.includes('Closed')`, 'search finds a closed card and says so');
      await cdp.press('Enter');
      await until(`(() => {
        const row = document.querySelector('[data-queue-row][aria-current="true"]');
        return Boolean(row?.innerText.includes('Completed staging verification')) &&
          row.dataset.cardId === document.querySelector('[data-card-detail]')?.dataset.cardId;
      })()`, 'Enter opens it in Closed');
      // Until it is gone, the closing window takes the press that is meant for the tab.
      await cdp.waitFor(`!document.querySelector('[aria-label="Command palette"]')`, 'palette closed by Enter');
      await cdp.selectTab('Open', '[data-inbox-queue]');
      await until(`document.querySelector('[data-card-detail]')?.dataset.cardId === ${q(CARD.draft)}`, 'back in Open the draft is open again');

      await cdp.click('[aria-label="Recent activity"]', 'Recent activity');
      await waitText('Synthetic E2E audit entry', 'activity entry');
      const activity = await text('[role="dialog"][aria-label="Recent activity"]');
      for (const entry of ['Asked for changes to the draft for Contact C', 'Put 5 cards back where they were', 'Done: 5 cards']) {
        check(activity.includes(entry), `the activity list records "${entry}"`);
      }
      check(!/\b[a-z]+(_[a-z]+)+\b/.test(activity), `the activity list has no name of the code in it: ${activity}`);
      await cdp.clickText('Answered: ', '[role="dialog"][aria-label="Recent activity"]');
      await cdp.waitFor(`document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') === ${q(CARD.waiting)}`, 'an entry opens its card');
      await cdp.waitFor(`!document.querySelector('[role="dialog"][aria-label="Recent activity"]')`, 'and the list closes');
      await cdp.selectTab('Open', '[data-inbox-queue]');

      await cdp.click('[aria-label="Recent activity"]', 'Recent activity');
      await waitText('Synthetic E2E audit entry', 'activity entry');
      await closeWindow();
      await cdp.waitFor(`!document.body.innerText.includes('Synthetic E2E audit entry')`, 'activity closed');

      await blurActive();
      await cdp.press('?');
      await cdp.waitFor(`Boolean(document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]'))`, 'shortcuts open');
      const guide = await text('[role="dialog"][aria-label="Keyboard shortcuts"]');
      for (const label of ['Write a reply', 'Dictate while held', 'Next card', 'Search, and go to any place', process.platform === 'darwin' ? '⌘K' : 'Ctrl+K']) {
        check(guide.includes(label), `the guide lists "${label}"`);
      }
      check(!guide.includes('Choose every safe default'), 'the guide leaves out the keys for questions on a draft card');
      await closeWindow();
      await cdp.waitFor(`!document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]')`, 'shortcuts closed');

      // Once from another screen and once from Settings itself.
      for (const [words, mark] of [['quiet hours', 'data-settings-alerts'], ['microphone', 'data-settings-voice']]) {
        await cdp.press('k', { meta: true });
        await cdp.waitFor(`Boolean(document.querySelector('[aria-label="Command palette"]'))`, 'palette open');
        await cdp.type(words);
        await until(`document.querySelector('[data-palette-result]')?.innerText.includes('Settings')`, `search finds the part of Settings by "${words}"`);
        await cdp.press('Enter');
        await until(`(() => {
          const view = document.querySelector('[data-settings-view]')?.getBoundingClientRect();
          const part = document.activeElement;
          const { top } = part.getBoundingClientRect();
          return Boolean(view) && part.hasAttribute(${q(mark)}) && top >= view.top && top < view.bottom - 60;
        })()`, 'and Settings opens at it, with the keyboard there');
        await cdp.waitFor(`!document.querySelector('[aria-label="Command palette"]')`, 'palette closed');
        await js(`document.querySelector('[data-settings-view]').dataset.seen = (document.querySelector('[data-settings-view]').dataset.seen ?? '') + '+'`);
      }
      check((await js(`document.querySelector('[data-settings-view]').dataset.seen`)) === '++', 'Settings stays the same page, with what was begun on it');
    });

    // ── 11. Workstreams: found, opened, searched, and put in order ──
    await section('workstreams: found, opened and searched', async () => {
      await goTo('workstreams');
      // The server looks by itself only once it runs for real, so this run asks for it as a person can
      await waitText('No workstreams yet', 'the page before anything was looked for');
      await cdp.clickText('Look now', '[data-work-page]');
      await waitRequest('/api/workstreams/find');
      await untilWork('Payments,Accessibility', 'the work of both groups is found');
      check(await js(ONE_LINE_WORK_NAMES), 'each name sits on one line');
      equal(
        await js(`Array.from(document.querySelectorAll('[data-work-title] [data-tab]')).map((tab) => tab.dataset.tab + ' ' + tab.dataset.count)`),
        ['all 2', 'needs_you 2', 'done 0', 'moving 2', 'waiting 0'],
        'the tabs count them by how they stand, and a review without a day is nothing for today. The two questions that are in none of them are'
      );
      const row = (await text(PAYMENTS)).replace(/\s+/g, ' ');
      for (const words of ['Needs you, no date', 'Review “PAY-42 Show invoice total”']) check(row.includes(words), `a row says "${words}"`);
      check((await text('[data-work-row][aria-label="Accessibility"]')).includes('Nothing for you'), 'and one that needs nothing says so at the same place');
      equal((await text('[data-work-nextup]')).trim(), 'Next: now, Alpha: Save the weekly report to the shared folder?', 'the line over the list says it for all of them, and names the question that waits now');
      check(!row.includes('Waits on'), 'a row whose work goes on names nobody that it waits on');
      check(!row.includes('PAY-44'), 'its tasks stay folded until a press');
      equal([await navBadge('workstreams'), await count('[data-nav-dot]')], [0, 0], 'no count on Workstreams, and no dot while nothing is done');

      // A press shows what needs the person there, beside a list that stays as it is
      const places = `[...document.querySelectorAll('[data-work-row]')].map((one) => Math.round(one.getBoundingClientRect().top))`;
      const still = await js(places);
      await cdp.pointerClick(`${PAYMENTS} > .work-row`, 'the middle of the Payments row');
      await until(`${CHOSEN_WORK} === 'Payments' && ${WORK_PART} === 'needs'`, 'a press shows what needs the person there');
      await until(`document.querySelector('[data-work-panel] [data-work-wait="you"]')?.innerText.includes('PAY-42 Show invoice total')`, 'the review that waits for them stands in the panel');
      equal([await count('[data-work-open]'), await js(places)], [0, still], 'nothing unfolds, and no line moves');
      await cdp.pointerClick('[data-work-part-tab="about"]', 'About in the panel');
      await until(`${WORK_PART} === 'about'`, 'another part of the panel');
      await cdp.pointerClick(`${PAYMENTS} [data-work-need]`, 'when it needs the person');
      await until(`document.querySelector('[data-work-panel] [data-work-asked]')?.innerText.includes('PAY-42 Show invoice total')`, 'a press on that opens the review that it means');

      await cdp.click(`${PAYMENTS} .work-arrow`, 'the arrow of Payments');
      await until(`Boolean(document.querySelector('${PAYMENTS}[data-work-open] [data-work-items="ready"]'))`, 'the arrow unfolds its tasks');
      const inside = await text(`${PAYMENTS} [data-work-items]`);
      for (const words of ['PAY-42', 'PAY-43', 'PAY-44']) check(inside.includes(words), `an unfolded workstream shows "${words}"`);
      for (const words of ['PAY-45', 'Clean up checkout fixtures']) check(!inside.includes(words), `and leaves out "${words}", which is done or no task`);
      await cdp.click(`${PAYMENTS} [data-work-done]`, 'the finished tasks');
      await waitText('PAY-45');
      equal(await count(`${PAYMENTS} a[href$="PAY-42"][rel="noopener noreferrer"]`), 1, 'a task has a safe link to its tool');
      await cdp.click(`${PAYMENTS} .work-arrow`, 'the arrow of Payments again');
      await until(`!document.querySelector('[data-work-open]')`, 'and folds them again');

      await cdp.click(`${PAYMENTS} [data-work-pulls="3"]`, 'the button with the number of its pull requests');
      await until(`${WORK_PART} === 'pulls' && document.querySelectorAll('[data-work-panel] [data-work-pull]').length === 3`, 'it lists all of them in the panel');
      const pulls = await text('[data-work-panel]');
      for (const words of ['Waiting on your review', "Waiting on Morgan's review", 'Approved', 'Clean up checkout fixtures']) check(pulls.includes(words), `the pull requests say "${words}"`);
      equal(await js(`[...document.querySelectorAll('[data-work-pull]')].map((one) => one.dataset.workPull)[0]`), '87', 'what waits on the person comes first');
      equal(await count('[data-work-panel] a[href$="pull/87"][rel="noopener noreferrer"]'), 1, 'a review leads to its pull request');
      await cdp.pointerClick('[data-work-part-tab="about"]', 'About in the panel');
      await until(`${WORK_PART} === 'about'`, 'the switch of the panel shows About');
      const about = await text('[data-work-panel]');
      for (const words of ['You wait for', 'Where it lives', 'studio/core']) check(about.includes(words), `About shows "${words}"`);
      check(!about.includes('Review: PAY-42'), 'and a review that holds nobody up is no next step');
      equal(await count('[data-work-page] :is(a[href^="t3code:"], a[href*="/threads/"])'), 0, 'no thread links');

      const showWork = (tab) => cdp.pointerClick(`[data-work-title] [data-tab="${tab}"]`, `Workstreams tab ${tab}`);
      await showWork('needs_you');
      await untilWork('Payments', 'only what needs the person, on whatever day');
      equal(await js(`[...document.querySelectorAll('[data-work-day]')].map((day) => day.dataset.workDay)`), ['today', 'no_date'], 'each day has its heading, and the last one is for what has none');
      await showWork('waiting');
      await untilWork('', 'nothing waits for others');
      await showWork('all');
      check(await focusOn('[aria-label="Search workstreams, tasks and people"]'), 'the search takes focus');
      await cdp.type('PAY-44');
      await until(`document.querySelector('${PAYMENTS} [data-work-found="task"]')?.innerText.includes('Support multiple billing addresses')`, 'the search finds a task by its key and names it');
      await untilWork('Payments', 'and leaves out the rest');
      await cdp.click('[aria-label="Clear the search"]');
      await untilWork('Payments,Accessibility', 'a cleared search shows all of it');
      await cdp.click('[data-work-check]', 'Check now');
      await waitRequest('/api/workstreams/tracker/refresh');
      await cdp.click('[data-workspace="ws-beta"]');
      await untilWork('Accessibility', 'the filter by group leaves out the others');
      await cdp.click('[data-workspace="all"]');

      // The search of the app finds one from any screen, and shows it where the panel has no place beside the list, too
      await cdp.setViewport({ width: 1100, height: 760, scale: 1 });
      await goTo('inbox');
      await blurActive();
      await cdp.press('k', { meta: true });
      await waitText('Start a new thread');
      await cdp.type('accessib');
      await waitText('Beta · One task is open.', 'a workstream with its group beside it');
      await cdp.press('Enter');
      await until(`${CHOSEN_WORK} === 'Accessibility' && Boolean(document.querySelector('[data-work-side="over"] [data-work-panel]'))`, 'and opens the page with that one chosen and in sight');
      await until(`!document.querySelector('[aria-label="Command palette"]')`, 'the search window is gone, or it takes the next press');
      await cdp.press('Escape');
      await until(`!document.querySelector('[data-work-side="over"]') && ${FOCUSED_WORK} === 'Accessibility'`, 'Escape closes the panel and goes back to its line');
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
    });

    await section('workstreams: context, Dismiss, a drag, and Undo', async () => {
      await cdp.pointerClick(`${PAYMENTS} .work-name`, 'Payments');
      await until(`${CHOSEN_WORK} === 'Payments'`, 'a press chooses it');
      await cdp.press('c');
      await until(`Boolean(document.activeElement?.matches('[data-work-context-field]'))`, 'C puts the caret into its context');
      await cdp.type('The checkout, and everything about invoices.');
      await cdp.press('Escape');
      await until(`document.querySelector('[data-work-context="written"]')?.innerText.includes('Saved')`, 'what was typed saves once the field is left');

      await js(`(() => {
        const real = window.fetch;
        window.fetch = (to, init) => (init?.method === 'PATCH' ? Promise.reject(new TypeError('Failed to fetch')) : real(to, init));
        window.online = () => { window.fetch = real; return true; };
        return true;
      })()`);
      await cdp.press('c');
      await until(`Boolean(document.activeElement?.matches('[data-work-context-field]'))`, 'C opens it again');
      await cdp.type(' Taxes too.');
      await cdp.pointerClick('[data-work-row][aria-label="Accessibility"] .work-name', 'Accessibility');
      await until(`${CHOSEN_WORK} === 'Accessibility'`, 'another one is open while the text cannot be saved');
      await cdp.pointerClick(`${PAYMENTS} .work-name`, 'Payments again');
      const UNSAVED = `Boolean(document.querySelector('[data-work-panel] [data-work-context-field]')?.value.endsWith(' Taxes too.'))`;
      await until(UNSAVED, 'what could not be saved is the first thing to see once it is opened again');
      const dismissPayments = async () => {
        await cdp.pointerClick(`${PAYMENTS} [data-work-dots]`, 'the menu of Payments');
        await cdp.waitFor(`Boolean(document.querySelector('[data-work-menu="all"]'))`, 'its menu');
        await cdp.clickText('Dismiss', '[data-work-menu]');
        await cdp.waitFor(`Boolean(document.querySelector('[data-work-menu="dismiss"]'))`, 'the three reasons');
        await cdp.clickText('Out of date', '[data-work-menu]');
        await untilWork('Accessibility', 'a dismissed one leaves the list');
        await until(`!document.querySelector('[data-work-menu]')`, 'the menu closes');
        await until(`${CHOSEN_WORK} === 'Accessibility' && ${FOCUSED_WORK} === 'Accessibility'`, 'whoever dismisses one goes on to the next, without the mouse');
      };
      await dismissPayments();
      await cdp.press('z', { ctrl: true });
      await until(`${CHOSEN_WORK} === 'Payments' && ${UNSAVED}`, 'and so it is once Undo brings it back');
      await js('window.online()');
      await cdp.clickText('Save it', '[data-work-panel]');
      await until(`document.querySelector('[data-work-context="written"]')?.innerText.includes('Taxes too.')`, 'and it saves from there');

      await dismissPayments();
      await cdp.click('[data-work-away="dismissed"] .work-fold', 'the dismissed ones');
      await cdp.click('[data-work-gone] [data-work-back]', 'Bring back');
      await untilWork('Payments,Accessibility', 'the foot of the page brings it back');
      await browser.navigate(`${synthetic.baseUrl}/?view=workstreams`);
      await untilWork('Payments,Accessibility', 'both stand after a reload');
      await cdp.pointerClick('[data-work-part-tab="about"]', 'About in the panel');
      await until(`document.querySelector('[data-work-panel] [data-work-context]')?.innerText.includes('everything about invoices')`, 'and so does what was written');

      equal(await js(PAYMENTS_GROUP), 'ws-alpha', 'a workstream starts in the group of its tracker');
      await cdp.drag(`${PAYMENTS} .work-status`, '[data-work-group-line="ws-beta"]');
      await until(`${PAYMENTS_GROUP} === 'ws-beta'`, 'a drag takes it to another group');
      await cdp.press('z', { ctrl: true });
      await until(`${PAYMENTS_GROUP} === 'ws-alpha'`, 'Undo puts it back');
    });

    // No agent has finished anything in this run, so the page is told of something. The way of the server has tests of its own, with two machines.
    await section('workstreams: what an agent finished', async () => {
      await goTo('inbox');
      await js(`(() => {
        const real = window.fetch;
        const piece = {
          id: 'piece-e2e', threadId: 'thread-e2e', thread: 'Readable buttons', link: null, machine: 'Studio', what: 'Every button can be read', look: 'Open the page with all buttons.',
          url: 'https://example.com/studio/site/pull/91', at: new Date(Date.now() - 480000).toISOString(), by: 'plan',
        };
        const calls = window.finishedCalls = [];
        let over = false;
        const isIt = ({ name }) => name === 'Accessibility' && !over;
        const tomorrow = new Date(Date.now() + 86400000);
        const grant = { what: 'File the grant', now: false, day: tomorrow.toLocaleDateString('sv'), at: tomorrow.toISOString(), is: 'by', card: null, about: null, url: null };
        const row = (one) => (isIt(one) ? { ...one, standing: 'done', apart: 'done', finished: [piece] } : one.name === 'Payments' ? { ...one, nextNeeded: grant, thenNeeded: [] } : one);
        // Nothing else needs the person, so the line over the list has a later day to name
        const calm = (group) => ({ ...group, askCards: [], nextNeeded: null, thenNeeded: [] });
        const all = (list, more) => ({ ...list, groups: list.groups.map(calm), workstreams: list.workstreams.map(row), ...more });
        const inside = (one) => (isIt(one) ? { ...row(one), finished: [{ ...piece, report: 'All 24 buttons are dark on light now.' }] } : one);
        const read = (path) => real(path).then((answer) => answer.json());
        const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        window.fetch = async (to, init = {}) => {
          const { pathname } = new URL(to?.url ?? to, location.href);
          const own = pathname.split('/api/workstreams')[1];
          const call = { '/finished/piece-e2e/seen': 'seen', '/finished/piece-e2e/reply': 'reply', '/undo': 'undo' }[own];
          if (call) {
            calls.push(call === 'reply' ? JSON.parse(init.body).message : call);
            over = call !== 'undo';
            if (call === 'reply') return json({ ok: true, keptOpen: false, askSuperseded: false, dispatchedMessage: 'sent', messageId: 'message-e2e', snapshot: await read('/api/snapshot') });
            return json(all(await read('/api/workstreams'), call === 'seen' && { undo: 'undo-e2e' }));
          }
          if (own === '' && (init.method ?? 'GET') === 'GET') return json(all(await read(to)));
          return /^\\/[^/]+$/.test(own ?? '') && (init.method ?? 'GET') === 'GET' ? json(inside(await read(to))) : real(to, init);
        };
        return true;
      })()`);
      const DONE_ROW = '[data-work-row][aria-label="Accessibility"]';
      const standing = `document.querySelector('${DONE_ROW}')?.dataset.standing`;
      const calls = () => js('window.finishedCalls');
      const place = () => js(`Math.round(document.querySelector('${DONE_ROW}').getBoundingClientRect().top)`);
      await goTo('workstreams');
      await until(`${standing} === 'done'`, 'the row is done');
      equal(await js(`[...document.querySelectorAll('[data-work-title] [data-tab]')].map((tab) => tab.getAttribute('aria-label') ?? tab.innerText.trim())[2]`), 'Done 1', 'the tab after "Needs you" counts it');
      const row = (await text(DONE_ROW)).replace(/\s+/g, ' ');
      for (const words of ['Done', 'Every button can be read']) check(row.includes(words), `its row says "${words}"`);
      const line = await text('[data-work-nextup]');
      check(/^Nothing needs you today\. Next: tomorrow, \d\d:\d\d, Payments: File the grant$/.test(line), `the line over the list says when they are needed next in all of it, and where: ${line}`);
      await cdp.pointerClick('[data-work-nextup] .work-nextup-next', 'the line over the list');
      await until(`${CHOSEN_WORK} === 'Payments' && document.querySelector('[data-work-part="needs"] [data-work-wait="you"]')?.innerText.includes('File the grant')`, 'a press on it opens what it names');
      const look = `document.querySelector('${DONE_ROW} [data-work-need="look"]')`;
      const saysHow = `${look}?.offsetParent && ${look}.textContent === 'Ready for you: Open the page with all buttons.'`;
      await until(saysHow, 'at the place where the other rows say when they need the person, this one says how to look at it');
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      await until(saysHow, 'on a phone, too');
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await cdp.pointerClick(`${DONE_ROW} .work-name`, 'Accessibility');
      await until(`${CHOSEN_WORK} === 'Accessibility' && ${WORK_PART} === 'done'`, 'the panel opens on what is finished');
      await until(`document.querySelector('[data-work-report]')?.innerText.includes('All 24 buttons')`, 'with what the agent wrote');
      equal(await js(`document.querySelector('[data-work-look]')?.innerText.trim()`), 'Open pull request #91', 'and the way to look at it');

      const stood = await place();
      await cdp.pointerClick('[data-work-good]', 'Looks good');
      await until(`${standing} === 'moving'`, 'it is off the list of what is done at once');
      equal(await place(), stood, 'and its line keeps its place');
      await waitText('Undo', 'the way back');
      await cdp.clickText('Undo');
      await until(`${standing} === 'done'`, 'Undo brings it back');
      equal(await calls(), ['seen', 'undo'], 'nothing went to the agent');

      await cdp.pointerClick(`${DONE_ROW} .work-name`, 'its line again');
      await cdp.press('a');
      await until(`document.activeElement?.closest('[data-work-done-foot]') && document.activeElement.matches('textarea')`, 'A goes into the field for what to change');
      await cdp.type('The one in the footer, too.');
      await cdp.press('Enter');
      await until(`document.querySelector('${DONE_ROW} .work-status')?.innerText === 'The agent has it.'`, 'one press sends it, and the row says that the agent has it');
      equal((await calls()).slice(2), ['The one in the footer, too.'], 'it went out once');
      await browser.navigate(`${synthetic.baseUrl}/?view=workstreams`);
      await untilWork('Payments,Accessibility', 'the list as the server has it');
    });

    // ── 12. Health ──
    await section('health', async () => {
      // The search of the app starts a thread, too
      await blurActive();
      await cdp.press('k', { meta: true });
      await waitText('Start a new thread');
      await cdp.clickText('Start a new thread');
      await cdp.waitFor(`Boolean(document.querySelector('#nw-project'))`, 'new workstream form');
      await closeWindow();
      await cdp.waitFor(`!document.querySelector('#nw-project')`, 'form closed');

      await goTo('health');
      await waitText('Everything works', 'health');
      check(!(await bodyHas('Quiet hours')), 'Health leaves alerts to Settings');
      check(!(await bodyHas('Rules for cards')), 'Health leaves the rules to Settings');
      equal(await navBadge('health'), 0, 'a healthy host raises no badge');

      // A refused key: the strip, the badge and the page say the same, and one button leads to the fix.
      const healthy = synthetic.store.listHealthChecks();
      synthetic.store.replaceHealthChecks([...healthy, { ...healthy[0], id: 'connector:linear', category: 'connector', name: 'Linear', state: 'broken', summary: 'Linear HTTP 401' }]);
      await browser.navigate(`${synthetic.baseUrl}/?view=workstreams`);
      await until(`document.querySelector('[data-health-strip]')?.innerText.includes('Linear does not accept the key')`, 'the strip names the fault');
      equal(await navBadge('health'), 1, 'the badge counts it');
      await cdp.clickText('Open Health', '[data-health-strip]');
      await waitText('1 thing needs a look', 'the list on Health');
      await until(`!document.querySelector('[data-health-strip]')`, 'no strip over Health itself');
      check(!(await bodyHas('Everything works')), 'Health is not green with a refused key');
      check(!(await bodyHas('HTTP 401')), 'Health shows no error code');
      await cdp.click('[data-health-fix="connectors"]', 'Connect again');
      await until(`Boolean(document.querySelector('[data-connectors-view]'))`, 'the button opens the tools');
      synthetic.store.replaceHealthChecks(healthy);
      const rule = synthetic.store.addRule({
        ruleType: 'boost', matchField: 'thread_id', matchValue: 'e2e-digest', matchName: 'Nightly digest', priorityOverride: 'high', reason: '', active: true,
      });
      await browser.navigate(synthetic.baseUrl);

      await goTo('settings');
      await waitText('Quiet hours', 'alerts in Settings');
      check(await bodyHas('Cards from the thread “Nightly digest” get high priority.'), 'Settings says what each rule does, and names its thread');
      synthetic.store.deleteRule(rule.id);

      await cdp.pointerClick('[data-settings-tab="about"]', 'About tab');
      await cdp.waitFor(`(document.querySelector('[data-about-version]')?.innerText ?? '').startsWith('Version ')`, 'the version that runs');
      check(/\bsh \S*\/scripts\/update\.sh/.test(await text('[data-update-command]')), 'About names the command for an update, with its folder');
      check((await text('[data-update-file]')).includes(`~/Downloads/${BRAND.name.toLowerCase()}.tar.gz`), 'About gives the file command');
      equal(await count('[data-update-file] [aria-label="Copy code"]'), 1, 'the file command has its own Copy');
      check((await js(`document.querySelectorAll('[data-notice]').length`)) > 15, 'About lists the work of others');
    });

    // ── 13. Phone layout ──
    await section('phone: 390 x 844, no sideways scroll', async () => {
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      await sleep(400);
      for (const view of ['settings', 'health', 'workstreams', 'comms', 'inbox']) {
        await goTo(view);
        await sleep(350);
        await noOverflow(`phone ${view}`);
        if (view === 'workstreams') {
          await untilWork('Payments,Accessibility', 'the workstreams on a phone');
          check(await js(ONE_LINE_WORK_NAMES), 'the names of workstreams fit on a phone');
          await cdp.click(`${PAYMENTS} .work-name`);
          await until(`Boolean(document.querySelector('[data-work-side="page"] [data-work-part="needs"] [data-work-wait="you"]'))`, 'a press opens a page that begins with what needs the person');
          for (const [part, shows] of [['needs', '[data-work-wait="you"]'], ['pulls', '[data-work-pull="87"]'], ['about', '[data-work-task="PAY-42"]']]) {
            await cdp.pointerClick(`[data-work-part-tab="${part}"]`, `${part} on the page`);
            await until(`Boolean(document.querySelector('[data-work-side="page"] [data-work-part="${part}"] ${shows}'))`, `its part ${part}`);
            await sleep(350);
            await noOverflow(`the page of a workstream, ${part}`);
            check(await js(`[...document.querySelectorAll('[data-work-side="page"] *')].every((n) => n.scrollWidth <= n.clientWidth || !['auto', 'scroll'].includes(getComputedStyle(n).overflowX))`), `and nothing in ${part} scrolls sideways`);
          }
          await cdp.click('[aria-label="Back to all workstreams"]');
          await until(`!document.querySelector('[data-work-side="page"]')`, 'and closes again');
          await cdp.setViewport({ width: 320, height: 400, scale: 2, mobile: true });
          await sleep(350);
          check(
            await js(`(() => { const notes = [...document.querySelectorAll('[data-work-note]')]; return notes.length > 0 && notes.every((note) => note.clientHeight > note.querySelector('p').offsetHeight + 8); })()`),
            'a notice above a list that is longer than the screen is as high as its words'
          );
          await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
        }
      }
      await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount - 3}`, 'phone queue');
      await openCard(CARD.artifacts);
      await sleep(500);
      await noOverflow('phone card');
      check(await js(`(() => { const b = document.querySelector('[aria-label="Back to Needs you"]'); return Boolean(b) && b.getClientRects().length > 0; })()`), 'a phone card has a way back to the queue');
      const cardOnPhone = `(() => {
        const card = document.querySelector('section[aria-label="Card"]');
        const field = card.querySelector('[data-prompt-composer] textarea').getBoundingClientRect();
        const onTop = (y) => card.contains(document.elementFromPoint(window.innerWidth / 2, y));
        return {
          bottom: card.getBoundingClientRect().bottom, height: window.innerHeight, covers: onTop(12) && onTop(card.getBoundingClientRect().bottom - 12),
          fieldHeight: field.height, fieldBottom: field.bottom, talk: card.querySelector('[role="region"]').clientHeight,
          bars: Array.from(document.querySelectorAll('[data-topbar], [data-tabbar]')).filter((n) => n.getClientRects().length > 0).map((n) => n.inert),
        };
      })()`;
      let phone = await js(cardOnPhone);
      check(phone.covers && phone.bottom === phone.height, 'an open card covers the whole phone');
      equal(phone.bars, [true, true], 'the bars behind it take no focus');
      check(phone.fieldHeight > 0 && phone.fieldBottom <= phone.height, 'the reply field ends inside the screen');
      check(phone.talk >= 560, `the conversation has most of the screen, ${phone.talk}px`);
      await cdp.click('[aria-label="Back to Needs you"]', 'back');
      await until(QUEUE_ON_SCREEN, 'queue back on the phone');
      equal(await js(`document.querySelector('[data-tabbar]').inert`), false, 'the tab bar works again on the list');

      // A keyboard covers the page instead of shrinking it, and only the visual viewport tells
      await js(`(() => {
        const view = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, width: 390, scale: 1 });
        Object.defineProperty(window, 'visualViewport', { value: view, configurable: true });
        window.keyboard = (px) => { view.height = 844 - px; view.dispatchEvent(new Event('resize')); };
        return true;
      })()`);
      await openCard(CARD.artifacts);
      await sleep(500);
      await js(`window.keyboard(336), true`);
      await until(`document.querySelector('section[aria-label="Card"]').getBoundingClientRect().bottom === 508`, 'the card ends at the keyboard');
      phone = await js(cardOnPhone);
      check(phone.fieldHeight > 0 && phone.fieldBottom <= 508, 'the reply field stays above the keyboard');
      await js(`window.keyboard(0), delete window.visualViewport`);
      await cdp.click('[aria-label="Back to Needs you"]', 'back');
      await until(QUEUE_ON_SCREEN, 'queue back after the keyboard');

      // Everything but Done stands behind More, at the size of a thumb
      await openCard(CARD.artifacts);
      await cdp.click('[data-card-more]', 'More');
      await cdp.waitFor(`Boolean(document.querySelector('[data-phone-sheet] [data-action="hide"]'))`, 'the sheet with the other actions');
      await sleep(400);
      const thumbs = await js(`Array.from(document.querySelectorAll('[data-phone-sheet] button, [data-phone-sheet] a, [data-card-header] button')).filter((n) => n.getBoundingClientRect().height < 43.5).map((n) => n.innerText || n.getAttribute('aria-label'))`);
      equal(thumbs, [], 'every action of a card is at least 44px high');
      await noOverflow('phone sheet');
      await cdp.click('[data-phone-sheet] [data-action="hide"]', 'Hide this card');
      await cdp.waitFor(`document.querySelector('[data-toast-offer]')?.innerText === 'Always hide this thread'`, 'the card is hidden, and its notice offers the rule');
      await cdp.waitFor(`!document.querySelector('[data-phone-sheet]')`, 'sheet closed');
      await sleep(400);
      // The round X and the name of the card look smaller, and reach further for a finger, but not over a button
      const tall = await js(`Array.from(document.querySelectorAll('[data-glass-toast][data-front] button:not([data-toast-open-card])')).filter((n) => n.innerText.trim()).map((n) => {
        const { x, y, width, height } = n.getBoundingClientRect();
        return [n.innerText.trim(), height >= 43.5, n.contains(document.elementFromPoint(x + width / 2, y + 2))];
      })`);
      equal(tall, [['Undo', true, true], ['Always hide this thread', true, true]], 'the buttons of the notice are at least 44px high, up to their top edge');
      await noOverflow('phone notice with an offer');
      await cdp.click('[data-toast-offer]', 'Always hide this thread');
      await waitText('Hidden from now on', 'the rule is saved');
      const [made, ...more] = synthetic.store.listRules();
      equal([made?.ruleType, made?.matchValue, more.length], ['suppress', synthetic.store.getCardById(CARD.artifacts).threadId, 0], 'it hides the cards of that thread');
      await cdp.clickText('Undo');
      await waitText('The rule is gone.', 'Undo takes the card and the rule back');
      equal(synthetic.store.listRules(), [], 'and no rule stays');
      await until(`document.querySelector('[data-covers-phone] [data-card-detail]')?.getAttribute('data-card-id') === ${q(CARD.artifacts)}`, 'the card is open again');

      // Turning a small tablet changes the layout in the middle of a sentence
      const typing = `document.activeElement === document.querySelector('[data-prompt-composer] textarea')`;
      check(await focusOn('[data-prompt-composer] textarea'), 'the reply field takes the focus');
      await cdp.setViewport({ width: 1024, height: 744, scale: 2, mobile: true });
      await until(`!document.querySelector('[data-covers-phone]')`, 'the wide layout');
      await sleep(200);
      check(await js(typing), 'the caret stays in the reply field on the wide side');
      await cdp.setViewport({ width: 744, height: 1024, scale: 2, mobile: true });
      await until(`Boolean(document.querySelector('[data-covers-phone]'))`, 'the phone layout');
      await sleep(200);
      check(await js(typing), 'and when it is turned back');
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      await cdp.click('[aria-label="Back to Needs you"]', 'back');
      await until(QUEUE_ON_SCREEN, 'queue back after the sheet');

      // A draft whose card is selected while the queue covers it is laid out hidden. Its field
      // has no size to measure then, and used to stay shut when the card was opened.
      await openCard(CARD.draft);
      await cdp.waitFor(`Boolean(document.querySelector('[data-card-detail] [data-draft-editor]'))`, 'draft field');
      await cdp.click('[aria-label="Back to Needs you"]', 'back');
      await goTo('health');
      await goTo('inbox');
      await until(QUEUE_ON_SCREEN, 'queue on the phone again');
      const hiddenDraft = await js(`(() => {
        const el = document.querySelector('[data-draft-editor]');
        return el ? el.getClientRects().length === 0 : null;
      })()`);
      equal(hiddenDraft, true, 'the selected draft is laid out behind the queue');
      await openCard(CARD.draft);
      const draftField = `(() => {
        const el = document.querySelector('[data-card-detail] [data-draft-editor]');
        if (!el || el.getClientRects().length === 0) return null;
        return { height: el.clientHeight, scroll: el.scrollHeight, value: el.value };
      })()`;
      await until(`Boolean(${draftField})`, 'draft field on screen');
      const field = await js(draftField);
      check(field.height >= 21 && field.scroll <= field.height + 1, 'a draft laid out behind the queue opens at the height of its text');
      check(field.value.includes('confirming Thursday at 15:00'), 'and shows the draft');
      await noOverflow('phone draft card');
      await cdp.click('[aria-label="Back to Needs you"]', 'back');
      await until(QUEUE_ON_SCREEN, 'queue back after the draft');

      // Comms shows one column at a time. The back gesture closes them one by one and never leaves the app.
      await goTo('comms');
      const goBack = () => js(`(history.back(), true)`);
      await js(`(document.querySelector('[data-comms-row]').click(), true)`);
      await until(`Boolean(document.querySelector('[data-comms-detail] [data-comms-back]'))`, 'a person opens over the list');
      await noOverflow('phone conversation');
      await cdp.click('[data-open-about]', 'the name at the top');
      await until(`Boolean(document.querySelector('[data-about-layer="sheet"] [data-about]'))`, 'the name opens the panel from below');
      await noOverflow('phone panel');
      await goBack();
      await until(`!document.querySelector('[data-about-layer]')`, 'back closes the panel');
      check(await js(`Boolean(document.querySelector('[data-comms-detail]'))`), 'and the conversation is still open');
      await goBack();
      await until(`!document.querySelector('[data-comms-detail]') && Boolean(document.querySelector('[data-comms-row]'))`, 'back again shows the list');
      await goBack();
      await until(QUEUE_ON_SCREEN, 'and from the list it leads to Needs you, inside the app');
    });

    // ── 14. One tap accepts a safe default, from the phone ──
    await section('approve default: one tap sends the safe default', async () => {
      await openCard(CARD.artifacts);
      const approve = '[data-decision-panel] [data-choice-button="default"]';
      await until(`Boolean(document.querySelector(${q(approve)})?.innerText.includes('Approve default'))`, 'a card with one safe default offers Approve default');
      check((await text('[data-decision-default]')).includes('Agent will: Save it to the shared folder at 17:00 PKT'), 'the default it takes is spelled out');
      await cdp.click(approve, 'Approve default');
      const path = `/api/cards/${CARD.artifacts}/decide`;
      await waitRequest(path);
      const body = requestsTo(path)[0].body;
      equal(
        body.decisions.map((d) => [d.index, d.choice, d.expectedDefaultAction]),
        [[0, 'default', 'Save it to the shared folder at 17:00 PKT']],
        'the request accepts the default it showed'
      );
      equal(body.expectedAskMessageId, ASK.artifacts, 'the request names the ask it answers');
      await waitBadge('inbox', FIXTURE.openCardCount - 4);
      const sent = synthetic.sentMessages().filter((m) => m.threadId === 'thread-e2e-4');
      equal(sent.length, 1, 'the reporting thread received one message');
      check(sent[0].text.includes('Save it to the shared folder at 17:00 PKT'), 'the message carries the accepted default');
    });

    // ── 15. A hidden group leaves the app while its work keeps arriving, and takes its workstreams along ──
    await section('groups: hide, keep collecting, move a workstream, show again', async () => {
      const openCards = synthetic.store.listCards('open');
      const alpha = openCards.filter((c) => c.workspace === 'ws-alpha').length;
      const beta = openCards.filter((c) => c.workspace === 'ws-beta').length;
      check(beta > 0, 'Beta has an open card to hide');
      const waiting = await navBadge('comms');
      const toggle = (id) => cdp.click(`[data-context-toggle="${id}"]`, `${id} switch`);
      const movePayments = async (group, id) => {
        await cdp.pointerClick(`${PAYMENTS} .work-name`, 'Payments');
        await cdp.press('g');
        await cdp.waitFor(`document.activeElement?.matches('[data-work-menu="move"] input')`, 'the groups, with the caret in their search');
        await cdp.type(group);
        await cdp.press('Enter');
        await until(`${PAYMENTS_GROUP} === ${q(id)}`, `Payments moves to ${group}`);
      };

      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await goTo('workstreams');
      await movePayments('Beta', 'ws-beta');
      await goTo('settings');
      await until(`document.querySelectorAll('[data-context]').length === 2`, 'Settings lists both groups');
      check(
        (await text('[data-context-visibility]')).replace(/\s+/g, ' ').startsWith('Groups Choose which ones you see. A hidden one sends no alerts, and is up to date when you show it again.'),
        'the section is called Groups and says what hiding does'
      );
      equal(await js(`document.querySelector('[data-workspace="all"]').innerText.trim()`), 'All', 'nothing is hidden yet');
      await cdp.click('[data-workspace="ws-beta"]', 'the group Beta');
      await toggle('ws-beta');
      await until(`document.querySelector('[data-context="ws-beta"]').innerText.includes('Hidden')`, 'the hidden group says so');
      await until(`!document.querySelector('[data-workspace]')`, 'with one group left there is nothing to choose, and the filter leaves the sidebar');
      await waitBadge('inbox', alpha);
      await waitBadge('comms', waiting - 1);
      await goTo('workstreams');
      await until(`document.querySelector('[data-work-away="hidden"]')?.dataset.count === '1'`, 'the foot of Workstreams has the way back to the hidden group');
      await untilWork('', 'its own workstream leaves with it, and so does the one that was moved there');
      if (alpha > 0) check((await text('[data-work-group="ws-alpha"]')).includes('Not in a workstream'), 'and only what waits in Alpha itself is listed');
      else check(await bodyHas('All of your work is hidden'), 'and the page says why nothing is listed');

      // What a collector stores when the hidden group gets a new ask
      synthetic.store.upsertCard({
        ...openCards[0], id: undefined, fingerprint: 'e2e_while_hidden', kind: 'decision', workspace: 'ws-beta',
        title: 'Region', summary: 'Asked while Beta was hidden', body: 'Asked while Beta was hidden',
        items: [], metadata: {}, threadId: null, threadTitle: null, threadLink: null, sourceRef: null, askMessageId: null,
        askCreatedAt: new Date().toISOString(),
      });
      await goTo('settings');
      await toggle('ws-beta');
      await waitBadge('inbox', alpha + beta + 1);
      await waitBadge('comms', waiting);
      await until(`document.querySelectorAll('[data-workspace]').length === 3`, 'the filter is back in the sidebar, with Beta');
      equal(await js(`document.querySelector('[data-workspace="all"]').getAttribute('aria-checked')`), 'true', 'it fell back to All while Beta was hidden');
      await goTo('inbox');
      await waitText('Asked while Beta was hidden', 'the ask that came in while it was hidden');
      await browser.navigate(synthetic.baseUrl);
      await goTo('workstreams');
      await untilWork('Payments,Accessibility', 'showing Beta brings back its own workstream and the one moved there');
      equal(await js(PAYMENTS_GROUP), 'ws-beta', 'the move survives a reload');
      await movePayments('Alpha', 'ws-alpha');

      await goTo('settings');
      await toggle('ws-alpha');
      await toggle('ws-beta');
      await waitBadge('inbox', 0);
      await goTo('workstreams');
      await until(`Boolean(document.querySelector('[data-work-empty="hidden"]')) && document.querySelector('[data-work-away="hidden"]')?.dataset.count === '2'`, 'Workstreams says so too, and lists both at its foot');
      for (const view of ['inbox', 'comms']) {
        await goTo(view);
        await until(`Boolean(document.querySelector('[data-all-contexts-hidden]'))`, `${view} says that all groups are hidden`);
      }
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      await sleep(300);
      await noOverflow('phone with every group hidden');
      await cdp.click('[data-all-contexts-hidden] button', 'Choose what to show');
      await until(`document.querySelectorAll('[data-context-hidden]').length === 2`, 'one tap opens the list of groups');
      await noOverflow('phone list of groups');
      equal((await text('[data-show-all-contexts]')).split('\n')[0], 'Show all groups', 'the button names what it shows');
      await cdp.click('[data-show-all-contexts]', 'Show all groups');
      await until(`document.querySelectorAll('[data-context-hidden], [data-show-all-contexts]').length === 0`, 'Show all groups brings every one back');
      await waitBadge('inbox', alpha + beta + 1);
      // A wide window shows the list next to the card. A phone would show the card that the reload above brought back.
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await goTo('inbox');
      await until(QUEUE_ON_SCREEN, 'the queue is back');
    });

    // ── 16. After an update an open page takes the version that runs ──
    await section('update: an open page takes the new version by itself, and waits for a press while a reply is half typed', async () => {
      // Only once, because the page that comes then asks too.
      cdp.on('Fetch.requestPaused', async ({ requestId }) => {
        await cdp.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
          body: Buffer.from('<script type="module" src="/assets/index-other.js"></script>').toString('base64'),
        });
        await cdp.send('Fetch.disable');
      });
      /**
       * For a minute nobody pressed anything. Then the live connection breaks, as when the server starts
       * again, and it gives out a page that is made of other files.
       */
      const update = async () => {
        await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${synthetic.baseUrl}/`, resourceType: 'Fetch' }] });
        await js(`((now) => { window.olderPage = true; Date.now = () => now() + 60_000; return true; })(Date.now)`);
        synthetic.app.server.closeAllConnections();
      };
      const errors = browser.consoleErrors.length;
      const comes = async (place, label) => {
        await until(`!window.olderPage && (${place})`, label);
        await waitText(`${BRAND.name} runs `, 'the version that runs');
        equal(await js(`[document.querySelector('[data-away-strip]'), location.search]`), [null, ''], 'no line any more, and nothing left in the address');
        // The browser reports the connection that broke.
        browser.consoleErrors.splice(errors);
      };

      const field = '[data-comms-dock] [data-composer-field]';
      const withMac = `document.querySelector('[data-conversation-header] h2')?.innerText === 'Contact Mac'`;
      // It was archived above, and only other messages open it again.
      await showMacChat('needs_reply', 'Later line');
      // With room for one column the list would be in front of it.
      await cdp.setViewport({ width: 900, height: 800, scale: 1 });
      await openPerson('Contact Mac');
      await until(`Boolean(document.querySelector(${q(field)}))`, 'a conversation with a reply field');
      check(await focusOn(field), 'the reply takes the caret');
      await cdp.type('On Friday');
      await update();
      await until(`document.querySelector('[data-away-strip]')?.innerText.includes('runs another version now')`, 'one line says that another version runs');
      await cdp.clickText('Reload now', '[data-away-strip]');
      await comes(`${withMac} && document.querySelector(${q(field)})?.value === 'On Friday'`, 'the new page shows the same conversation, with what was typed');
      check(await focusOn(field), 'the reply takes the caret again');
      await cdp.press('a', { ctrl: true });
      await cdp.press('Backspace');
      await until(`document.querySelector(${q(field)}).value === ''`, 'the reply is empty again');

      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await showPeople('all');
      await update();
      await comes(`${withMac} && Boolean(document.querySelector('[data-comms-tab="all"]'))`, 'the new page comes by itself, with the same list and the same conversation');

      await goTo('settings');
      await cdp.pointerClick('[data-settings-tab="connectors"]', 'Tools');
      await update();
      await comes(`document.querySelector('[data-settings-tab][aria-selected="true"]')?.dataset.settingsTab === 'connectors'`, 'and with the same section of Settings');

      await cdp.pointerClick('[data-settings-tab="general"]', 'Automation');
      const time = '[data-alert-time="start"]';
      await until(`Boolean(document.querySelector(${q(time)}))`, 'the time when the quiet hours start');
      check(await focusOn(time), 'the time takes the focus');
      await js(`document.querySelector(${q(time)}).dispatchEvent(new Event('input', { bubbles: true }))`);
      await update();
      await comes(`Boolean(document.querySelector(${q(time)}))`, 'a time that a person picked does not hold the new page back');
    });

    // ── 17. What an agent asks with T3's own form stands in the card, and one press sends all of it ──
    await section('a question of T3: its form in the card, by mouse and on a phone', async () => {
      const questions = readQuestions([
        { id: 'size', header: 'Size', question: 'Which size should the banner have?',
          options: [{ label: 'Small', description: 'Fits above the menu' }, { label: 'Large', description: 'Fills the first screen' }] },
        { id: 'pages', header: 'Pages', question: 'On which pages should it show?', multiSelect: true, minSelections: 2, required: true,
          options: ['Home', 'Prices', 'Help'].map((label) => ({ label, description: label })) },
        { id: 'words', header: 'Question 3', question: 'What should it say?', options: [] },
      ]);
      const question = { requestId: 'request-e2e', mark: questionsMark('request-e2e', questions), questions };
      // As once this computer is connected to its T3, which takes the answers.
      const { namesReplies } = synthetic.environments;
      synthetic.environments.namesReplies = () => true;
      synthetic.environments.answerQuestion = async (_card, _question, drafts) => toldAnswers(questions, answersFor(questions, drafts));
      const { card } = synthetic.store.upsertCard({
        ...synthetic.store.listCards('open')[0], id: undefined, fingerprint: 'e2e_question', kind: 'decision', workspace: 'ws-alpha', priority: 'urgent',
        title: 'Banner for the shop: Which size should the banner have?', summary: 'Which size should the banner have?', body: 'Which size should the banner have?',
        items: [], recommendedDefault: null, threadId: 'thread-e2e-banner', threadTitle: 'Banner for the shop', sourceRef: null, askMessageId: null,
        threadLink: 't3-thread://v2/env-e2e/thread-e2e-banner', askCreatedAt: new Date().toISOString(),
        metadata: { t3Question: question, t3RuntimeRequest: { type: 'user_input_request', requestId: 'request-e2e', turnItemId: 'item-e2e', questions: [], status: 'waiting' } },
      });
      await browser.navigate(synthetic.baseUrl);
      await goTo('inbox');
      await openCard(card.id);
      const FORM = '[data-chat-variant="ask"] [data-question-form]';
      const button = `document.querySelector(${q(`${FORM} [data-send-answers]`)})`;
      const pick = (label) => js(`(Array.from(document.querySelectorAll(${q(`${FORM} label`)})).find((row) => row.innerText.startsWith(${q(label)})).click(), true)`);
      const read = (await text(FORM)).replace(/\s+/g, ' ');
      for (const words of ['Size Which size should the banner have?', 'Large Fills the first screen', 'Pick at least 2.', 'What should it say?']) check(read.includes(words), `the form says "${words}"`);
      check(!/Question 3|Home Home/.test(read), 'and leaves out a heading that only counts and an explanation that only repeats');
      equal(await count('[data-prompt-composer], [data-decision-panel]'), 0, 'there is no other way to answer');
      await pick('Large');
      await pick('Home');
      equal(await js(`${button}.disabled`), true, 'the button waits until every question has its answer');
      await noOverflow('a question on a wide window');

      // On a phone the same choices are there, and a finger reaches the button at the end.
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      const holdNoMore = await holdConversations();
      const openAgain = async () => {
        await browser.navigate(synthetic.baseUrl);
        if (!(await count(FORM))) await openCard(card.id);
        await until(`Boolean(${button})`, 'the form on a phone');
      };
      await openAgain();
      // The conversation comes while the person is back in the list. Its question is in sight once the card is open again.
      await cdp.click('[aria-label="Back to Needs you"]', 'back');
      await js(`(window.letConversationIn(), true)`);
      await until(`document.querySelectorAll('[data-card-detail] [data-chat-row]').length > 10`, 'the conversation behind the list');
      // Longer than a card that has just opened goes on finding its place.
      await sleep(1600);
      await openCard(card.id);
      await until(`document.querySelector(${q(FORM)}).getBoundingClientRect().top < 400`, 'the question in sight');

      await openAgain();
      await holdNoMore();
      equal(await js(`Array.from(document.querySelectorAll(${q(`${FORM} input:checked`)})).length`), 2, 'what was picked is still picked');
      await pick('Help');
      await typeWhileItComes(`${FORM} textarea[aria-label^="Your answer"]`, 'Closed', ' on Friday');
      await until(`!${button}.disabled`, 'the button is on once all is answered');
      await blurActive();
      const place = await js(`(() => {
        ${button}.scrollIntoView({ block: 'nearest' });
        const box = ${button}.getBoundingClientRect();
        return { height: box.height, free: ${button}.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
      })()`);
      check(place.free && place.height >= 44, `a finger reaches the button (${q(place)})`);
      await noOverflow('a question on a phone');
      await cdp.pointerClick(`${FORM} [data-send-answers]`, 'Send answers');
      const path = `/api/cards/${card.id}/answer`;
      await waitRequest(path);
      equal(requestsTo(path).map(({ body }) => body), [{ requestId: 'request-e2e', mark: question.mark, answers: {
        size: { picks: [1], own: null }, pages: { picks: [0, 2], own: null }, words: { picks: [], own: 'Closed on Friday' },
      } }], 'one press sends the places of the picks and the own words, for the question that was shown');
      await until(`!document.querySelector('[data-queue-row][data-card-id="${card.id}"]')`, 'the card is answered');
      equal(synthetic.store.getCardById(card.id).metadata.t3Question.told.map(({ answer }) => answer), [['Large'], ['Home', 'Help'], ['Closed on Friday']], 'and keeps what the agent got');
      synthetic.environments.namesReplies = namesReplies;
    });

    // ── 17. More groups than a phone is wide: the chosen one can be seen ──
    await section('phone: the chosen group is in sight, also after a reload', async () => {
      const ROW = '[role="radiogroup"][aria-label="Groups"]';
      const inSight = (name, label) => until(`(() => {
        const one = document.querySelector(${q(`${ROW} [aria-checked="true"]`)});
        const box = one?.getBoundingClientRect();
        return one?.innerText.trim() === ${q(name)} && box.left >= 0 && box.right <= window.innerWidth;
      })()`, label);
      for (const name of ['Northwind website', 'Harbor studio', 'Spring fair']) {
        equal(await js(`fetch('/api/workstreams/groups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${q(JSON.stringify({ name }))} }).then((answer) => answer.status)`), 200, `a new group, ${name}`);
      }
      await until(`document.querySelectorAll(${q(`${ROW} [aria-checked]`)}).length === 6`, 'the new groups stand in the row');
      check(await js(`document.querySelector(${q(ROW)}).scrollWidth > window.innerWidth`), 'the row is wider than the phone');
      // Pressed where it stands, because `clickText` brings it into view by itself.
      await js(`[...document.querySelectorAll(${q(`${ROW} [aria-checked]`)})].find((one) => one.innerText.trim() === 'Spring fair').click()`);
      await inSight('Spring fair', 'the group that was tapped is in sight');
      await browser.navigate(synthetic.baseUrl);
      await inSight('Spring fair', 'and after a reload');
      // Another window gives the first one a longer name, so all the others move on
      const rename = async (name) => {
        const id = await js(`fetch('/api/workstreams').then((answer) => answer.json()).then(({ groups }) => groups.find((one) => one.name.startsWith('Northwind')).id)`);
        equal(await js(`fetch(${q(`/api/workstreams/groups/${id}`)}, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: ${q(JSON.stringify({ name }))} }).then((answer) => answer.status)`), 200, 'a group gets another name');
        await until(`document.querySelector(${q(ROW)}).innerText.includes(${q(name)})`, name);
      };
      await rename('Northwind website and four shops');
      await inSight('Spring fair', 'and when a group before it gets a longer name');
      const row = `document.querySelector(${q(ROW)}).parentElement`;
      await js(`(${row}.scrollTo({ left: 0, behavior: 'instant' }), true)`);
      await rename('Northwind website, four shops and a warehouse');
      equal(await js(`${row}.scrollLeft`), 0, 'a row that the person has moved stays where it is');
      await cdp.clickText('All', ROW);
      await inSight('All', 'and so is All');
      await noOverflow('a phone with more groups than it is wide');
    });

    // ── 18. The other fields of a card keep the caret too: the draft in the conversation, and the reply box below it ──
    await section('a conversation that comes late: a draft and a reply that a person types meanwhile', async () => {
      const holdNoMore = await holdConversations();
      for (const field of ['[data-draft-editor]', '[data-prompt-composer] textarea']) {
        await browser.navigate(synthetic.baseUrl);
        await openCard(CARD.draft);
        await typeWhileItComes(field, 'Until', ' then');
        check((await js(`document.querySelector(${q(field)}).value`)).includes('Until then'), `all that was typed is there: ${field}`);
      }
      await holdNoMore();
    });

    // ── 19. What the person's own words settle folds at once, but nothing moves below a hand, and nothing typed goes away ──
    await section('an answer in own words: read, folded with the words, and the card leaves with Undo', async () => {
      const FIELD = '[data-prompt-composer] textarea';
      const READING = '[data-answer-reading]';
      /** The line that leads to the questions of the same card under another day. */
      const REST = '[data-other-rows]';
      const row = (number) => `[data-decision-row][data-index="${number - 1}"]`;
      const reads = [];
      /** The next Tuesday that is more than a day away. A day counts only when the words name it. */
      const TUESDAY = [2, 3, 4, 5, 6, 7, 8].map((days) => new Date(Date.now() + days * 86_400_000)).find((day) => day.getUTCDay() === 2).toISOString().slice(0, 10);
      readAnswer = ({ items }) => new Promise((resolve) => {
        reads.push((settled, words, again, moved) => resolve(settled && {
          items: items.map(({ number }) => ({
            number, settled: settled.includes(number) ? 'yes' : again.includes(number) ? 'open_again' : number in moved ? 'moved' : 'no',
            words: settled.includes(number) || number in moved ? words : '', day: moved[number] ?? '',
          })),
          asksBack: again.length > 0,
        }));
      });
      /** The plan's answer to the words that were sent last: the items that they settle, those that they open again, and the day of those that they move. With null it could not read them. */
      const settle = async (settled, words, again = [], moved = {}) => {
        for (let i = 0; i < 160 && reads.length === 0; i += 1) await sleep(50);
        check(reads.length === 1, `the plan reads "${words}" once`);
        reads.pop()(settled, words, again, moved);
      };
      const item = (itemNumber, ask, defaultAction = '') => ({
        itemNumber, ask, defaultAction, hasDefault: defaultAction !== '', reversible: defaultAction !== '', deadlinePkt: null, deadlineAt: null,
      });
      const { card } = synthetic.store.upsertCard({
        ...synthetic.store.listCards('open')[0], id: undefined, fingerprint: 'e2e_own_words', kind: 'decision', workspace: 'ws-alpha', priority: 'urgent',
        title: 'Banner for the fair: Take the three sketches?', summary: 'Take the three sketches?', body: 'Sketch 24 of the banner is ready.',
        items: [item(1, 'Take the three sketches? Reply "accept A, B and C", or "no" to any one.'), item(2, 'Which day does it go up?', 'Thursday at 09:00'),
          item(3, 'Keep the old one?', 'Keep it for a week'), item(4, 'Who prints it?', 'The shop on the corner'), item(5, 'Take the frame along?', 'Yes, with four screws')],
        recommendedDefault: null, threadId: 'thread-e2e-banner', threadTitle: 'Banner for the fair', sender: 'Banner for the fair', sourceRef: null, askMessageId: 'msg-ban-24',
        threadLink: 't3-thread://v2/env-e2e/thread-e2e-banner', askCreatedAt: new Date().toISOString(), metadata: {},
      });
      const isOpen = `document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') === ${q(card.id)}`;
      const inList = `Boolean(document.querySelector('[data-queue-row][data-card-id="${card.id}"]'))`;
      const openItems = (number, label) => until(`${isOpen} && document.querySelector('[data-decision-panel]')?.getAttribute('data-open-count') === '${number}'`, label);
      const field = () => js(`(() => { const one = document.querySelector(${q(FIELD)}); return [document.activeElement === one, one.value]; })()`);
      const stateOf = (number) => js(`(({ state, settled }) => [state, settled ?? null])(document.querySelector(${q(row(number))}).dataset)`);
      const middleOf = (selector) => js(`(() => { const box = document.querySelector(${q(selector)}).getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; })()`);
      const pointAt = async (selector) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await middleOf(selector)) });
      /** Sends words from the reply field, and waits until the card says that they are read. */
      const write = async (words) => {
        await cdp.pointerClick(FIELD, 'the reply field');
        await cdp.type(words);
        await cdp.press('Enter');
        await until(`Boolean(document.querySelector('[data-card-detail] ${READING}'))`, `the card says that "${words}" is read`);
      };
      const hasLeft = `!(${inList}) && !(${isOpen}) && Boolean(document.querySelector('[data-card-detail]'))`;
      /** Puts an item off, and picks a line of the menu that asks until when. */
      const notNow = async (number, line) => {
        await cdp.pointerClick(`${row(number)} [data-choice-button="hold"]`, `Not now for item ${number}`);
        await cdp.waitFor(`Boolean(document.querySelector('[role="menu"] ${line}'))`, 'it asks until when');
        const day = await js(`document.querySelector('[role="menu"] ${line}').dataset.notNow`);
        await cdp.click(`[role="menu"] ${line}`, `until: ${day}`);
        await cdp.waitFor(`!document.querySelector('[role="menu"]')`, 'and the menu is gone');
        return day;
      };

      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await browser.navigate(synthetic.baseUrl);
      await goTo('inbox');
      await openCard(card.id);
      await openItems(5, 'five open items');
      const heightInList = () => js(`document.querySelector('[data-queue-row][data-card-id="${card.id}"]').getBoundingClientRect().height`);
      const tall = await heightInList();
      await cdp.pointerClick(FIELD, 'the reply field');
      await cdp.type('accept on all');
      await cdp.press('Enter');
      await until(`document.querySelectorAll('[data-card-detail] ${READING}, [data-queue-row][data-card-id="${card.id}"] ${READING}').length === 2`, 'the card and its row say that the answer is read');
      equal([await count('[data-decision-count]'), await heightInList()], [0, tall], 'where the count stood, and its row is no taller for it');
      equal(await field(), [true, ''], 'the words are sent at once, and the field is ready for more');
      await cdp.type('And');
      await settle([1], 'accept on all');
      await openItems(4, 'the item that the words settle is no longer open');
      await until(`document.querySelector(${q(row(1))}).dataset.state === 'answered'`, 'it folds');
      equal(await text(`${row(1)} [data-answer-words]`), '“accept on all”', 'with the words under it');
      equal(await text('[data-decision-count]'), '4 open', 'and the count goes down');
      equal(await field(), [true, 'And'], 'what the person types meanwhile stays, with the caret');

      // The pointer rests on the third item while the words for it are read.
      await cdp.type(' the defaults for 2 and 3');
      await cdp.press('Enter');
      await until(`Boolean(document.querySelector('[data-card-detail] ${READING}'))`, 'the next words are read');
      await pointAt(row(3));
      const places = () => js(`[...document.querySelectorAll('[data-decision-row], [data-safe-defaults]')].map((one) => { const box = one.getBoundingClientRect(); return [box.top, box.width, box.height].map(Math.round); })`);
      const stood = await places();
      await settle([2, 3], 'the defaults for 2 and 3');
      await openItems(2, 'two more are settled');
      equal([await stateOf(2), await stateOf(3)], [['pending', 'true'], ['pending', 'true']], 'they are ticked, and do not fold below the pointer');
      equal(await places(), stood, 'nothing there changes its place or its size');
      await pointAt('[data-card-detail] header');
      await until(`[2, 3].every((number) => document.querySelector('[data-decision-row][data-index="' + (number - 1) + '"]').dataset.state === 'answered')`, 'they fold once it is elsewhere');

      // One of the last two goes to another day, and back.
      const isFolded = (number) => `document.querySelector(${q(row(number))}).dataset.state === 'answered'`;
      await write('The frame can wait until Tuesday');
      await settle([], 'The frame can wait until Tuesday', [], { 5: TUESDAY });
      await openItems(1, 'an item that the words move to another day leaves for a row of its own');
      check(/^1 more question for Tue \d+ \w+$/.test(await text(REST)), 'a line says so');
      equal(await count(`[data-queue-row][data-card-id="${card.id}"]`), 2, 'and the list has both');
      await cdp.click(`${REST} [data-other-row]`, 'the line to that row');
      await until(`Boolean(document.querySelector(${q(`${row(5)} [data-decision-moved]`)}))`, 'there the item says that it was moved');
      check(/^Moved to \w+ \d+ \w+\s+Undo\s+“The frame can wait until Tuesday”$/.test(await text(`${row(5)} [data-decision-moved]`)), 'with that day, the words and Undo');
      equal([await count('[data-decision-row]'), await stateOf(5)], [1, ['pending', null]], 'and it is still open, alone there');
      await cdp.click(`${row(5)} [data-undo-move]`, 'Undo');
      await until(`!document.querySelector('[data-decision-moved]')`, 'Undo gives it its old day back');
      await openItems(2, 'and the two stand in one row again');
      await until(`!document.querySelector('${REST}') && document.querySelectorAll('[data-queue-row][data-card-id="${card.id}"]').length === 1`, 'which is all there is of the card');

      // They type an answer of their own for the fifth item when their words settle the fourth, above it.
      await write('the shop is fine');
      await cdp.click(`${row(5)} [data-choice-button="override"]`, 'an answer of their own');
      const OWN = `${row(5)} [data-decision-override]`;
      await until(`document.activeElement === document.querySelector(${q(OWN)})`, 'the caret is in its field');
      await cdp.type('Only two');
      /** Where that field is, once it stands still: the line with Send slides in below it. */
      const ownTop = async () => {
        const look = () => js(`Math.round(document.querySelector(${q(OWN)}).getBoundingClientRect().top)`);
        let [was, now] = [null, await look()];
        for (let i = 0; i < 40 && now !== was; i += 1) {
          await sleep(100);
          [was, now] = [now, await look()];
        }
        return now;
      };
      const stoodAt = await ownTop();
      await settle([4], 'the shop is fine');
      await openItems(1, 'the one above is settled');
      equal([await stateOf(4), await ownTop()], [['pending', 'true'], stoodAt], 'and does not fold while they type, so their field stays where it is');
      await cdp.press('a', { ctrl: true });
      await cdp.press('Backspace');
      await cdp.press('Escape');
      await cdp.click(`${row(5)} [data-choice-button="override"]`, 'no answer of their own');
      await write('Who prints it, again?');
      await until(isFolded(4), 'it folds once they are elsewhere');
      await settle([], 'Who prints it, again?', [4]);
      await openItems(2, 'a question about it opens it again');

      // The last of it.
      const before = await navBadge('inbox');
      await write('yes to both');
      await settle([4, 5], 'yes to both');
      await until(hasLeft, 'with nothing left open it leaves the list, and the next one opens');
      await waitText('Your answer closed this card', 'the notice');
      await waitBadge('inbox', before - 1);
      await cdp.clickText('Undo');
      await until(isOpen, 'Undo brings it back');
      await openItems(2, 'with the items that the last words had closed');

      // The same while the person writes on.
      await write('yes, both of them');
      await cdp.type('One more');
      await settle([4, 5], 'yes, both of them');
      await openItems(0, 'nothing is open any more');
      equal(await text('[data-decision-count]'), 'All answered', 'the card says so');
      equal([await field(), await navBadge('inbox')], [[true, 'One more'], before], 'and stays while something is typed');
      await cdp.press('a', { ctrl: true });
      await cdp.press('Backspace');
      await until(hasLeft, 'it leaves once that is taken back');
      await cdp.clickText('Undo');
      await until(isOpen, 'and Undo brings it back again');

      // A finger rests on the panel when the plan answers.
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      await browser.navigate(synthetic.baseUrl);
      if (!(await js(isOpen))) await openCard(card.id);
      await openItems(2, 'the same card on a phone');
      await cdp.pointerClick(FIELD, 'the reply field');
      await cdp.type('both are fine');
      await cdp.click('[aria-label="Send reply"]', 'Send');
      await until(`(() => {
        const view = document.querySelector('[data-card-detail] [role="region"]').getBoundingClientRect();
        const signs = Array.from(document.querySelectorAll('[data-card-detail] ${READING}, [data-go-below]')).filter((one) => one.innerText.includes('Reading your answer'));
        return signs.map((one) => one.getBoundingClientRect()).some(({ top, bottom }) => top >= view.top && bottom <= view.bottom);
      })()`, 'the phone says that the answer is read, where the person sees it');
      await noOverflow('a phone while the answer is read');
      await js(`(document.querySelector(${q(row(4))}).scrollIntoView({ block: 'center' }), true)`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await middleOf(`${row(4)} [data-decision-ask]`)] });
      await settle([4, 5], 'both are fine');
      await openItems(0, 'nothing is open any more, below the finger');
      equal(await stateOf(4), ['pending', 'true'], 'and nothing folds there');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await until(`!(${inList}) && !(${isOpen})`, 'the card leaves once the finger has lifted');
      await waitText('Your answer closed this card', 'the notice on a phone');
      await noOverflow('a phone after the card has left');

      // Words close the card while "Not now" is chosen for the items that they settle. Once that is sent it counts more, and these are open again.
      await cdp.clickText('Undo');
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await browser.navigate(synthetic.baseUrl);
      if (!(await js(isOpen))) await openCard(card.id);
      await openItems(2, 'the same card on a wide window');
      await write('the last two as you said');
      for (const number of [4, 5]) await notNow(number, '[data-not-now="none"]');
      await settle([4, 5], 'the last two as you said');
      await openItems(2, 'the items with a choice in them stay open');
      /** How the card is filed, and the numbers of the items that have an answer. */
      const filedAs = async (status) => {
        const now = () => synthetic.store.getCardById(card.id);
        for (let i = 0; i < 160 && now().status !== status; i += 1) await sleep(50);
        return [now().status, Object.keys(now().metadata.answeredDecisions?.items ?? {}).map((index) => Number(index) + 1)];
      };
      equal(await filedAs('done'), ['done', [1, 2, 3, 4, 5]], 'although the words closed the card');
      await cdp.click('[data-send-decisions]', 'Send answers');
      equal(await filedAs('open'), ['open', [1, 2, 3]], 'which opens it again, with these two');
      await until(`${isOpen} && ${inList} && !document.querySelector('[data-decision-row][data-state="on-its-way"]')`, 'and it never left the list');
      await openItems(2, 'where both are open');

      // Words close the card while the person writes on, and what they write asks something back.
      await write('now yes to both');
      await cdp.type('Wait, who prints it?');
      await settle([4, 5], 'now yes to both');
      await openItems(0, 'they close the card');
      await cdp.press('Enter');
      const isSent = (words) => synthetic.sentMessages().some((one) => one.text.endsWith(words));
      for (let i = 0; i < 160 && !isSent('Wait, who prints it?'); i += 1) await sleep(50);
      check(isSent('Wait, who prints it?'), 'the question goes to the agent');
      await until(`Boolean(document.querySelector('[data-card-detail] ${READING}'))`, 'and is read as well');
      equal([(await filedAs('done'))[0], await js(`${isOpen} && ${inList}`)], ['done', true], 'the card is closed, and stays here for as long as that is read');
      await pointAt(row(5));
      const below = await places();
      await settle([], 'Wait, who prints it?', [4]);
      await openItems(1, 'the item that they ask about is open again');
      equal([await stateOf(4), await places()], [['open-again', null], below], 'it says so, and stands folded, so nothing moves below the pointer');
      await pointAt('[data-card-detail] header');
      await until(`document.querySelector(${q(row(4))}).dataset.state === 'pending'`, 'it opens once the pointer is elsewhere');
      equal([await filedAs('open'), await field()], [['open', [1, 2, 3, 5]], [true, '']], 'the card is open, and the caret is still in its field');
      await cdp.type('The shop on the corner');
      await cdp.press('Enter');
      await until(`!(${inList}) && !(${isOpen})`, 'an answer to the only open item takes the card away at once');
      await settle([4], 'The shop on the corner');
      equal(synthetic.sentMessages().filter((one) => one.threadId === 'thread-e2e-banner').map((one) => one.text.split('\n').at(-1)),
        ['accept on all', 'And the defaults for 2 and 3', 'The frame can wait until Tuesday', 'the shop is fine', 'Who prints it, again?', 'yes to both', 'yes, both of them', 'both are fine', 'the last two as you said', '5. Not now. Do not act on this yet.',
          'now yes to both', 'Wait, who prints it?', 'The shop on the corner'], 'the agent got each message once, and nothing else');

      // A move to another day, typed beside a button for another item, and then in the field of the item itself.
      const { card: tasks } = synthetic.store.upsertCard({
        ...card, id: undefined, fingerprint: 'e2e_moves', title: 'The fair: Call the bank', summary: 'Call the bank', body: 'Three things are yours.',
        items: [item(1, 'Call the bank about the new card'), item(2, 'Sign the lease of the hall'), item(3, 'Write to the band')],
        threadId: 'thread-e2e-hall', threadTitle: 'The fair', sender: 'The fair', askMessageId: 'msg-hall-1', threadLink: 't3-thread://v2/env-e2e/thread-e2e-hall',
      });
      const openTasks = (number, label) => until(`document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') === ${q(tasks.id)} &&
        document.querySelector('[data-decision-panel]')?.getAttribute('data-open-count') === '${number}'`, label);
      const isMoved = (number) => `Boolean(document.querySelector(${q(`${row(number)} [data-decision-moved]`)}))`;
      await browser.navigate(synthetic.baseUrl);
      await openCard(tasks.id);
      await openTasks(3, 'three things that only the person can do');
      await cdp.click(`${row(1)} [data-choice-button="done"]`, 'Done');
      await cdp.pointerClick(FIELD, 'the reply field');
      await cdp.type('Move the others to Tuesday next week.');
      await cdp.click('[data-send-decisions]', 'Send answers');
      await settle([], 'Move the others to Tuesday next week.', [], { 2: TUESDAY, 3: TUESDAY });
      await until(`${isMoved(2)} && ${isMoved(3)}`, 'words beside a button move the items that it leaves open');
      await openTasks(2, 'which stay open');
      equal((await stateOf(1))[0], 'answered', 'and the button answers its own');
      await cdp.click(`${row(2)} [data-undo-move]`, 'Undo');
      await until(`!(${isMoved(2)})`, 'one of them gets its old day back');
      await openTasks(1, 'and stands without the other, whose day is still to come');
      check(/^1 more question for Tue \d+ \w+$/.test(await text(REST)), 'the line leads to that one');
      await cdp.click(`${row(2)} [data-choice-button="override"]`, 'an answer of their own');
      await until(`document.activeElement === document.querySelector(${q(`${row(2)} [data-decision-override]`)})`, 'the caret is in the field of that item');
      await cdp.type('Move to Tuesday next week');
      await until(`document.querySelector('[data-send-summary]')?.innerText === 'Sends “2. Move to Tuesday next week”'`, 'beside Send stands what the agent gets');
      equal(await text('[data-decision-outcome]'), '2 questions stay open', 'and that the item stays open');
      await cdp.click('[data-send-decisions]', 'Send answers');
      await settle([], 'Move to Tuesday next week', [], { 2: TUESDAY });
      await until(`${isMoved(2)} && ${isMoved(3)}`, 'a move typed there moves it too');
      await openTasks(2, 'and is no answer to it');
      equal([(await stateOf(2))[0], synthetic.store.getCardById(tasks.id).status], ['pending', 'open'], 'so it stays, and its card too');
      // "Not now" asks until when. A day from there stands on the item like one that words gave it, with Undo.
      const tomorrow = await notNow(2, '[data-not-now]');
      await until(`document.querySelector(${q(`${row(2)} [data-choice-button="hold"]`)}).innerText.startsWith('Not now · ')`, 'the day stands on the button until it is sent');
      await cdp.click('[data-send-decisions]', 'Send answers');
      for (let i = 0; i < 160 && synthetic.store.getCardById(tasks.id).items[1].needed?.day !== tomorrow; i += 1) await sleep(50);
      await until(`/^Moved to \\w+ \\d+ \\w+\\s+Undo$/.test(document.querySelector(${q(`${row(2)} [data-decision-moved]`)})?.innerText ?? '')`, 'the item stands under that day, with Undo and without words that nobody wrote');
      equal([(await stateOf(2))[0], synthetic.store.getCardById(tasks.id).status], ['pending', 'open'], 'and stays open');
      await cdp.click(`${row(2)} [data-undo-move]`, 'Undo');
      await until(`!(${isMoved(2)})`, 'Undo gives it its old day back here too');
      await cdp.click(`${REST} [data-other-row]`, 'the line to the other one');
      await until(isMoved(3), 'the other one is where the words had moved it');
      await cdp.click(`${row(3)} [data-undo-move]`, 'Undo');
      await openTasks(2, 'with its old day it joins the first');

      // The last buttons with words beside them: they move an item that was answered before, and then something that is not on the card.
      for (const number of [2, 3]) await cdp.click(`${row(number)} [data-choice-button="done"]`, `Done for item ${number}`);
      await cdp.pointerClick(FIELD, 'the reply field');
      await cdp.type('Move the first one to Tuesday after all.');
      await until(`document.querySelector('[data-decision-outcome]')?.innerText === 'Closes the card, unless your words move something'`, 'beside Send stands that such words can keep the card');
      await cdp.click('[data-send-decisions]', 'Send answers');
      await settle([], 'Move the first one to Tuesday after all.', [], { 1: TUESDAY });
      await until(isMoved(1), 'the item that was answered before is open again under its new day');
      await openTasks(1, 'and the buttons answer the other two');
      // Beside words in the reply box a button of the only open item waits for Send.
      await cdp.pointerClick(FIELD, 'the reply field');
      await cdp.type('Move the standup to Tuesday too.');
      await cdp.click(`${row(1)} [data-choice-button="done"]`, 'Done');
      await cdp.click('[data-send-decisions]', 'Send answers');
      await settle(null, 'Move the standup to Tuesday too.');
      const KEPT = '[data-card-detail] [data-kept-open]';
      await until(`Boolean(document.querySelector(${q(KEPT)}))`, 'words that nobody could read keep the card, and it says so');
      equal([await text('[data-decision-count]'), (await text(KEPT)).replace(/\s+/g, ' ')],
        ['All answered', 'Kept open, because you moved something Undo “Move the standup to Tuesday too.”'], 'with these words and Undo');
      await cdp.click(`${KEPT} [data-undo-move]`, 'Undo');
      await until(`document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') !== ${q(tasks.id)}`, 'with Undo the card goes');
      await waitText('Your answer closed this card', 'and the notice says why');
      equal(synthetic.store.getCardById(tasks.id).status, 'done', 'it is closed');
      const said = synthetic.sentMessages().filter((one) => one.threadId === 'thread-e2e-hall').map((one) => one.text.split('\n').filter((line) => line && !line.startsWith('[Re: ')));
      check(/^2\. Not now, I come back to this on \w+ \d+ \w+\. Do not act on this yet\.$/.test(said[2]?.join('\n')), `the agent got the day in words: ${said[2]}`);
      equal(said.toSpliced(2, 1),
        [['1. Done.', 'Move the others to Tuesday next week.'], ['2. Move to Tuesday next week'], ['2. Done.', '3. Done.', 'Move the first one to Tuesday after all.'],
          ['1. Done.', 'Move the standup to Tuesday too.']], 'and all of the others, word for word');

      // An agent works on a card of due tasks, and what it asks stands in that card.
      const { sync, environments, store } = synthetic;
      const [at, own] = [new Date().toISOString(), { threadId: 'thread-e2e-due', threadTitle: 'Move the first one', threadLink: 't3-thread://v2/env-e2e/thread-e2e-due' }];
      const { card: due } = store.upsertCard({
        ...card, id: undefined, fingerprint: 'e2e_due', kind: 'tracker_triage', source: 'tracker', title: '2 tracker items due', summary: 'STU-1 and STU-2 are due', body: 'STU-1 and STU-2 are due', items: [],
        threadId: null, threadTitle: null, threadLink: null, sender: 'Linear', askMessageId: null, metadata: { trackerItemIds: ['linear:e2e-1', 'linear:e2e-2'] },
      });
      const { startedThread } = environments;
      environments.startedThread = (id, thread) => (thread !== own.threadId ? startedThread.call(environments, id, thread) : {
        machine: { environmentId: 'env-e2e', environmentName: 'This device', environmentKind: 'desktop', activeRoute: 'local', stale: false, linkOut: 'app' },
        title: own.threadTitle, there: true, run: 'over', runId: 'run-due',
      });
      sync.requests.kept.keep({
        cardIds: [due.id], press: 'press-due', words: 'Move the first one', text: '', environmentId: 'env-e2e', machine: 'This device', projectId: 'project-e2e', project: 'Studio', plan: null,
        worktree: false, threadId: own.threadId, messageId: 'msg-due-1', told: ['linear:e2e-1', 'linear:e2e-2'], askedAt: at, startedAt: at, run: 'over', runId: 'run-due', runAt: at,
      });
      const { card: ask } = store.upsertCard({
        ...card, ...own, id: undefined, fingerprint: 'e2e_due_ask', title: 'Move the first one', summary: 'Which one is the first?', body: 'Two things before I move it.',
        items: [item(1, 'Which one is the first?', 'The older one'), item(2, 'Does Dana know about it?')], askMessageId: 'msg-due-2',
      });
      const threads = store.listWorkstreams();
      store.replaceWorkstreams([...threads, { ...threads[0], id: own.threadId, threadId: own.threadId, title: own.threadTitle, threadLink: own.threadLink }]);
      const isDue = `document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') === ${q(due.id)}`;
      const openInDue = (number, label) => until(`${isDue} && document.querySelector('[data-decision-panel]')?.getAttribute('data-open-count') === '${number}'`, label);
      await browser.navigate(synthetic.baseUrl);
      await openCard(due.id);
      await openInDue(2, 'what the agent asks stands in the card of due tasks');
      await write('the older one, and yes');
      await cdp.type('One more');
      await settle([1, 2], 'the older one, and yes');
      await openInDue(0, 'it stays there while the person writes on');
      equal([store.getCardById(ask.id).status, await field()], ['done', [true, 'One more']], 'although the words have closed it');
      await cdp.press('a', { ctrl: true });
      await cdp.press('Backspace');
      await until(`${isDue} && !document.querySelector('[data-decision-panel]')`, 'it goes once they are done, and the card stays');
      await waitText('Your answer settled this question', 'the notice');
      await cdp.clickText('Undo');
      await openInDue(2, 'Undo puts it back into the card');
      equal([store.getCardById(ask.id).status, store.getCardById(due.id).status], ['open', 'open'], 'and both are open');
      environments.startedThread = startedThread;
      store.replaceWorkstreams(threads);
    });

    // ── 20. A sign-in that an agent asks for in T3 is shown whole, however long its words are, and given right there ──
    await section('a sign-in that T3 asks for: all of it in the card, and given there, by mouse and on a phone', async () => {
      const host = 'signin.a-long-name-for-one-company.region-north-2.example.com';
      const page = `https://${host}/device?state=${'9f8e7d6c'.repeat(40)}`;
      const words = {
        reason: `The build needs the **private packages**.\nOpen ${page} and enter the code.\n\nThe [help page](https://help.example.org/sign-in) says more.`
          + '\n\n\u05ea\u05d5\u05d3\u05d4 [Rules](https://rules.example.org/) [Prices](https://prices.example.org/) \u05ea\u05d5\u05d3\u05d4',
        url: page, code: 'KLMN-4821', isWhole: true,
        fields: [
          { name: 'user', label: 'Email', placeholder: 'you@example.com', isHidden: false, isOptional: false },
          { name: 'password', label: 'Password', placeholder: null, isHidden: true, isOptional: false },
          { name: 'team', label: 'Team', placeholder: null, isHidden: false, isOptional: true },
        ],
      };
      const line = 'Sign-in: Private packages';
      const asks = (name, label, words) => synthetic.store.upsertCard({
        ...synthetic.store.listCards('open')[0], id: undefined, fingerprint: `e2e_${name}`, kind: 'auth_grant', workspace: 'ws-alpha', priority: 'urgent',
        title: `Nightly build: Sign-in: ${label}`, summary: `Sign-in: ${label}`, body: `Sign-in: ${label}`, items: [], recommendedDefault: null,
        threadId: `thread-e2e-${name}`, threadTitle: 'Nightly build', sender: 'Nightly build', sourceRef: null, askMessageId: null,
        threadLink: `t3-thread://v2/env-e2e/thread-e2e-${name}`, askCreatedAt: new Date().toISOString(),
        metadata: { t3SignIn: { id: `item-${name}`, kind: 'secret', label, words },
          t3RuntimeRequest: { type: 'secret_request', turnItemId: `item-${name}`, label, status: 'waiting' } },
      }).card;
      const card = asks('packages', 'Private packages', words);
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await browser.navigate(synthetic.baseUrl);
      await goTo('inbox');
      await openCard(card.id);
      const ASK = '[data-chat-variant="ask"] [data-sign-in="secret"]';
      const whole = async () => (await text(ASK)).replace(/\s+/g, ' ');
      const read = await whole();
      for (const part of [line, 'The build needs the private packages. Open', 'help page (help.example.org) says more.', 'Code KLMN-4821', `Open ${host}`,
        'Email · you@example.com', 'Password', 'Team · optional']) check(read.includes(part), `the card says "${part}"`);
      check(!read.includes('9f8e7d6c'), 'and leaves out what follows the host in the address of a page');
      equal(await count(`${ASK} strong, ${ASK} br`), 2, 'the formatting and the line break of the agent are there');
      equal(await js(`Array.from(document.querySelectorAll(${q(`${ASK} a[href*=".example.org"]`)}), (link) => {
        const [words, site] = Array.from(link.querySelectorAll('bdi'), (part) => part.getBoundingClientRect());
        return words.right <= site.left || words.bottom <= site.top;
      })`), [true, true, true], 'each link stands before its address, also between words that are read from right to left');
      const elsewhere = '[data-prompt-composer], [data-decision-panel], [data-detail-dock] textarea';
      equal(await count(`${elsewhere}, ${ASK} input`), 0, 'nothing here takes an answer before this computer is connected to its T3');
      check((await text('[data-answer-in-t3]')).includes('Connect this computer in Machines to answer it here, or answer it in'), 'and the card says what to do');
      equal(await js(`document.querySelector(${q(`${ASK} [data-sign-in-link]`)}).href`), page, 'the button opens the page of the sign-in');
      await noOverflow('a sign-in on a wide window');

      // As once it is connected. T3 then says word for word what it asks for, and takes the answer.
      const mark = '5e'.repeat(32);
      const { environmentFeed } = synthetic.sync;
      synthetic.sync.environmentFeed = (...asked) => {
        const feed = environmentFeed(...asked);
        const connected = (one) => ({ ...one, metadata: { ...one.metadata, t3SignIn: { ...one.metadata.t3SignIn, kept: undefined, form: { mark, isReadable: true } } } });
        return { ...feed, cards: feed.cards.map((one) => (one.metadata.t3SignIn ? connected(one) : one)) };
      };
      synthetic.environments.mayAnswer = () => true;
      let t3Takes;
      let t3Refuses;
      synthetic.environments.answerSignIn = () => new Promise((taken, refused) => { [t3Takes, t3Refuses] = [taken, refused]; });

      // The host of a page must be readable to its end, since the end says whose page it is.
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      const holdNoMore = await holdConversations();
      await browser.navigate(synthetic.baseUrl);
      if (!(await count(ASK))) await openCard(card.id);
      await until(`Boolean(document.querySelector(${q(`${ASK} [data-sign-in-link]`)}))`, 'the sign-in on a phone');
      await holdNoMore();
      const button = await js(`(() => {
        const link = document.querySelector(${q(`${ASK} [data-sign-in-link]`)});
        link.scrollIntoView({ block: 'center' });
        const [box, name] = [link, link.querySelector('span span span')].map((one) => one.getBoundingClientRect());
        return { height: box.height, inside: name.left >= box.left && name.right <= box.right && name.top >= box.top && name.bottom <= box.bottom,
          words: link.innerText.trim(), free: link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
      })()`);
      check(button.free && button.inside && button.height >= 44 && button.words === `Open ${host}`, `a finger reaches the button, which shows the whole host (${q(button)})`);
      await noOverflow('a sign-in on a phone');

      // A person fills it in with the keyboard of the phone, and sees what they typed only while they ask for it.
      const secret = 'blue-Kettle_94!x';
      const fields = (what) => js(`Array.from(document.querySelectorAll(${q(`${ASK} input`)}), (field) => field.${what})`);
      const inField = (what) => js(`document.activeElement.matches(${q(`${ASK} input`)}) && document.activeElement.${what}`);
      /** Whether what was typed stands anywhere on the page or in the browser but in its field. */
      const isKept = () => js(`[document.documentElement.outerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some((one) => one.includes(${q(secret)}))`);
      equal(await count(elsewhere), 0, 'the form is the only way to answer');
      equal(await fields('type'), ['text', 'password', 'text'], 'what T3 says is secret is hidden');
      await typeWhileItComes(`${ASK} [data-sign-in-field="user"]`, 'dana', '@example.com');
      await cdp.press('Enter');
      equal(await inField('dataset.signInField'), 'password', 'Enter leads to the next field');
      await cdp.type(secret);
      for (const type of ['text', 'password']) {
        await cdp.pointerClick(`${ASK} button[aria-label="Show Password"]`);
        equal([await inField('type'), await inField('selectionStart')], [type, secret.length], 'a press shows it, the next one hides it, and the caret stays at its end');
      }
      equal(await isKept(), false, 'what is typed is in its field alone');
      await cdp.press('Enter');
      equal(await inField('dataset.signInField'), 'team', 'from there to the last one');
      for (const which of ['save', 'decline']) {
        const place = await js(`(() => {
          const button = document.querySelector(${q(`${ASK} [data-sign-in-${which}]`)});
          button.scrollIntoView({ block: 'nearest' });
          const box = button.getBoundingClientRect();
          return { height: box.height, free: button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
        })()`);
        check(place.free && place.height >= 44, `a finger reaches the button to ${which} (${q(place)})`);
      }
      const answersTo = (one) => requestsTo(`/api/cards/${one.id}/sign-in`).map(({ body }) => body);
      const isClosed = (one) => `!document.querySelector('[data-queue-row][data-card-id="${one.id}"]')`;
      await cdp.press('Enter');
      await waitRequest(`/api/cards/${card.id}/sign-in`);
      equal(answersTo(card), [{ signInId: 'item-packages', mark, answer: { type: 'save', values: { user: 'dana@example.com', password: secret } } }],
        'Enter in the last field saves it once, for the request that was shown, without the field that is empty');
      equal(await fields('value'), ['', '', ''], 'the fields are empty while it is on its way');
      t3Takes();
      await until(isClosed(card), 'the card closes once T3 has it');
      equal(synthetic.store.getCardById(card.id).resolutionNote, 'saved_in_dusk', 'and says that it was saved');
      equal(await isKept(), false, 'nothing of it is left on the page or in the browser');

      // The one key that a card is about needs no second label, and a person can say no to it.
      const key = (name, label) => asks(name, label, { reason: 'Needed to publish.', url: null, code: null, isWhole: true,
        fields: [{ name: null, label, placeholder: 'npm_…', isHidden: true, isOptional: false }] });
      const other = key('key', 'Package key');
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await browser.navigate(synthetic.baseUrl);
      await openCard(other.id);
      await until(`Boolean(document.querySelector(${q(`${ASK} [data-sign-in-decline]`)}))`, 'the form on a wide window');
      equal([await count(`${ASK} label`), await fields('placeholder'), await js(`document.querySelector(${q(`${ASK} [data-sign-in-save]`)}).disabled`)], [0, ['npm_…'], true],
        'the field says what goes in, and there is nothing to save yet');
      await noOverflow('the form of a sign-in on a wide window');
      // A press in the first moment counts for the card that stood here before.
      await sleep(900);
      await cdp.pointerClick(`${ASK} [data-sign-in-decline]`);
      await waitRequest(`/api/cards/${other.id}/sign-in`);
      equal(answersTo(other), [{ signInId: 'item-key', mark, answer: { type: 'decline' } }], 'one press declines it');
      t3Takes();
      await until(isClosed(other), 'the declined card closes');
      equal(synthetic.store.getCardById(other.id).resolutionNote, 'declined_in_dusk', 'and says that it was declined');

      // T3 takes its time, and the person goes on with the next card, which asks for the same thing in the same place.
      const { HostError } = await import('../server/dist/t3-host/types.js');
      const [slow, next] = [key('slow', 'Upload key'), key('next', 'Signing key')];
      await browser.navigate(synthetic.baseUrl);
      await openCard(slow.id);
      await cdp.pointerClick(`${ASK} input`);
      await cdp.type(secret);
      await cdp.press('Enter');
      await waitRequest(`/api/cards/${slow.id}/sign-in`);
      await openCard(next.id);
      const errors = browser.consoleErrors.length;
      t3Refuses(new HostError('T3 did not take this answer.', 409));
      await waitText('Not sent', 'what became of the answer to the card before');
      equal([await fields('value'), await isKept()], [[''], false], 'what was typed for one card comes into no field of the next one');
      // The browser reports the refused request too.
      for (let i = 0; i < 40 && browser.consoleErrors.length === errors; i += 1) await sleep(50);
      browser.consoleErrors.splice(errors);
    });

    // ── 20. What an agent asks leave for stands whole in the card, and no press counts before a person can have read it ──
    await section('an approval that T3 waits on: whole in the card, and answered there, by mouse and on a phone', async () => {
      const { HostError } = await import('../server/dist/t3-host/types.js');
      // As once this computer is connected to its T3, which says what the agent wants and takes the answers.
      const asked = new Map();
      const takes = async (answer) => (answer.decision === 'decline' ? 'declined_in_dusk' : 'allowed_in_dusk');
      let t3 = takes;
      Object.assign(synthetic.environments, {
        mayAnswer: () => true,
        approval: async ({ threadId }) => ({ approval: asked.get(threadId), kept: null, tried: null }),
        answerApproval: (_card, _approval, _mark, answer) => t3(answer),
      });
      const [mark, nextMark] = ['a1'.repeat(32), 'b2'.repeat(32)];
      const line = 'Wants to run a command';
      const wants = (name, words, reason) => {
        const [threadId, requestId, itemId] = [`thread-e2e-${name}`, `request-${name}`, `item-${name}`];
        asked.set(threadId, {
          requestId, mark, kind: 'command', title: null, called: null, tool: null, words, fields: [], change: null, reason, app: null, hooks: null, despite: null, folder: '/work/shop',
          choices: ['accept', 'acceptForSession', 'decline'].map((decision) => ({ decision, label: null, warning: null })), takesReason: true,
        });
        return synthetic.store.upsertCard({
          ...synthetic.store.listCards('open')[0], id: undefined, fingerprint: `e2e_${name}`, kind: 'auth_grant', workspace: 'ws-alpha', priority: 'urgent',
          title: `Shop release: ${line}`, summary: line, body: line, items: [], recommendedDefault: null, threadId, threadTitle: 'Shop release',
          sender: 'Shop release', sourceRef: null, askMessageId: null, threadLink: `t3-thread://v2/env-e2e/${threadId}`, askCreatedAt: new Date().toISOString(),
          metadata: { t3Approval: { requestId, itemId, kind: 'command', version: 'c3'.repeat(32) },
            t3RuntimeRequest: { type: 'approval_request', requestId, turnItemId: itemId, status: 'waiting' } },
        }).card;
      };
      const ASK = '[data-chat-variant="ask"] [data-approval="command"]';
      const button = (decision) => `${ASK} [data-approve="${decision}"]`;
      const isOn = (decision) => `document.querySelector(${q(button(decision))})?.hasAttribute('aria-disabled') === false`;
      const answersTo = (one) => requestsTo(`/api/cards/${one.id}/approval`).map(({ body }) => body);
      const isClosed = (one) => `!document.querySelector('[data-queue-row][data-card-id="${one.id}"]')`;

      const release = wants('release', 'pnpm run release --to staging\u200b', 'The shop needs its **new banner**, see [the plan](https://plan.example.org/).');
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await browser.navigate(synthetic.baseUrl);
      await goTo('inbox');
      // Somebody presses the button at the very moment it appears.
      await js(`(window.countsAfter = new Promise((counts) => {
        let from = 0;
        const watch = new MutationObserver(() => {
          const button = document.querySelector(${q(button('accept'))});
          if (!button) return;
          if (!from) {
            from = performance.now();
            button.click();
          } else if (!button.hasAttribute('aria-disabled')) {
            watch.disconnect();
            counts(performance.now() - from);
          }
        });
        watch.observe(document.body, { subtree: true, childList: true, attributeFilter: ['aria-disabled'] });
      }), true)`);
      await openCard(release.id);
      const after = await js(`window.countsAfter`);
      check(after >= 990, `a press counts once the buttons stood there for a second (${Math.round(after)} ms)`);
      const read = (await text(ASK)).replace(/\s+/g, ' ');
      for (const part of [line, 'Command pnpm run release --to stagingU+200B', 'The agent\'s folder /work/shop',
        'Why, in the words of the agent The shop needs its **new banner**, see [the plan](https://plan.example.org/).',
        'A mark such as U+200B stands for a letter that does not show']) check(read.includes(part), `the card says "${part}"`);
      equal(await count(`${ASK} [data-agent-words] :is(strong, a, button), [data-prompt-composer], [data-decision-panel]`), 0,
        'what the agent wrote is text alone, and the buttons are the only way to answer');
      const before = browser.requests.length;
      for (const [key, more] of [['d'], ['D', { shift: true }], ['o'], ['h'], ['r'], ['Enter', { ctrl: true }]]) await cdp.press(key, more);
      await sleep(200);
      equal([browser.requests.length, answersTo(release)], [before, []], 'no key answers it, and neither did the press that came too soon');
      await noOverflow('an approval on a wide window');
      await cdp.pointerClick(button('accept'), 'Allow once');
      await waitRequest(`/api/cards/${release.id}/approval`);
      equal(answersTo(release), [{ requestId: 'request-release', mark, decision: 'accept' }], 'one press allows it once, for the words that were shown');
      await until(isClosed(release), 'the card closes once T3 has the answer');
      equal(synthetic.store.getCardById(release.id).resolutionNote, 'allowed_in_dusk', 'and says that it was allowed');

      // A command that is longer than a phone: its end has to be in sight, and its start as well.
      const lines = [...Array.from({ length: 50 }, (_, i) => `echo "Step ${i + 1}"`), `tar --create --file ${'shop-'.repeat(60)}old.tar public`, 'rm -r public/old'];
      const tidy = wants('tidy', lines.join('\n'), null);
      await browser.navigate(synthetic.baseUrl);
      await openCard(tidy.id);
      await cdp.setViewport({ width: 390, height: 844, scale: 2, mobile: true });
      const holdNoMore = await holdConversations();
      await browser.navigate(synthetic.baseUrl);
      if (!(await count(ASK))) await openCard(tidy.id);
      await until(`Boolean(document.querySelector(${q(button('accept'))}))`, 'the approval on a phone');
      equal(await js(`Array.from(document.querySelector(${q(`${ASK} [data-agent-words="code"]`)}).querySelectorAll('p'), (one) => one.textContent)`), lines, 'the whole command is there');
      await noOverflow('a long command on a phone');
      // Longer than a card that has just opened goes on finding its place.
      await sleep(1600);
      await js(`(document.querySelector(${q(button('accept'))}).click(), true)`);
      equal([await js(isOn('accept')), answersTo(tidy)], [false, []], 'no press counts while the end of it is out of sight');
      const toEnd = () => js(`(document.querySelector(${q(`${ASK} [data-approval-answers]`)}).scrollIntoView({ block: 'end' }), true)`);
      await toEnd();
      await until(isOn('accept'), 'a press counts once the person came to the end');
      for (const decision of ['decline', 'accept', 'acceptForSession']) {
        const place = await js(`(() => {
          const button = document.querySelector(${q(button(decision))});
          const box = button.getBoundingClientRect();
          return { height: box.height, free: button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
        })()`);
        check(place.free && place.height >= 44, `a finger reaches the button for ${decision} (${q(place)})`);
      }

      // The agent moved to another folder meanwhile, so what stands there now is not what the person read.
      const errors = browser.consoleErrors.length;
      t3 = async () => {
        asked.set(tidy.threadId, { ...asked.get(tidy.threadId), folder: '/work/shop-two', mark: nextMark });
        throw new HostError('The agent changed what it asks. Read it again, then answer.', 409);
      };
      await cdp.pointerClick(button('accept'), 'Allow once');
      await until(`Boolean(document.querySelector('[data-approval-start]'))`, 'the way back to the start');
      check((await text(`${ASK} [role="alert"]`)).includes('The agent changed what it asks. Read it again, then answer.'), 'the card says that it reads another way now');
      await sleep(1300);
      equal(await js(isOn('accept')), false, 'no press counts before the start was in sight again');
      await cdp.pointerClick('[data-approval-start]', 'Go to the start');
      await until(`(() => { const { top } = document.querySelector(${q(`${ASK} [data-agent-words]`)}).getBoundingClientRect(); return top > 0 && top < innerHeight; })()`, 'the start of the command');
      // It counts as seen once the browser has drawn it there.
      await js(`new Promise((rest) => requestAnimationFrame(() => requestAnimationFrame(rest)))`);
      for (let i = 0; i < 40 && browser.consoleErrors.length === errors; i += 1) await sleep(50);
      browser.consoleErrors.splice(errors);

      // A person writes with the keyboard of the phone why not. That goes with a no alone.
      t3 = takes;
      await typeWhileItComes(`${ASK} [data-approval-reason]`, 'Not on', ' a Friday');
      await holdNoMore();
      await blurActive();
      await toEnd();
      await until(isOn('decline'), 'the button for a no');
      equal([await js(isOn('accept')), await js(isOn('acceptForSession'))], [false, false], 'nothing can be allowed while a reason against it stands there');
      await noOverflow('an approval on a phone');
      await cdp.pointerClick(button('decline'), 'Decline');
      await waitRequest(`/api/cards/${tidy.id}/approval`, 2);
      equal(answersTo(tidy), [{ requestId: 'request-tidy', mark, decision: 'accept' }, { requestId: 'request-tidy', mark: nextMark, decision: 'decline', feedback: 'Not on a Friday' }],
        'one press says no with the reason, for the words that stand there now');
      await until(isClosed(tidy), 'the declined card closes');
      equal(synthetic.store.getCardById(tidy.id).resolutionNote, 'declined_in_dusk', 'and says that it was declined');
    });

    // ── 21. Maintenance agent: chat puts a card off, remembers a sentence, and Undo brings the card back ──
    await section('maintenance agent: chat acts on the open card, remembers a sentence and takes it back', async () => {
      const { card: target } = synthetic.store.upsertCard({
        ...synthetic.store.listCards()[0], id: undefined, fingerprint: 'e2e_maintenance_chat', kind: 'decision', workspace: 'ws-alpha', priority: 'normal',
        status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
        title: 'Approve `spring-release` notes', summary: 'Approve spring-release notes', body: 'Ready for the spring release notes.',
        items: [], recommendedDefault: null, threadId: 'thread-e2e-release', threadTitle: 'Spring release',
        sourceRef: null, askMessageId: null, threadLink: null, askCreatedAt: new Date().toISOString(), metadata: {},
      });
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await browser.navigate(synthetic.baseUrl);
      await goTo('inbox');
      await cdp.click(`[data-queue-row][data-card-id=${q(target.id)}]`, 'maintenance test card');
      await until(`document.querySelector('[data-card-detail]')?.getAttribute('data-card-id') === ${q(target.id)}`, 'maintenance test card open');
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const rule = "Plane is Northwind's, Linear is ours";
      readMaintenance = async (prompt) => {
        const asked = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
        return {
          data: {
            say: '',
            changes: [
              { do: 'put_off', ids: [asked.open], to: '', text: '', at: `${tomorrow}T09:00`, because: 'put this off until tomorrow' },
              { do: 'remember', ids: [], to: '', text: rule, at: '', because: rule },
            ],
            look: [], options: [], agent: '', opens: [],
          },
        };
      };
      await cdp.click('[data-maintenance-button]', 'Maintenance agent button');
      await until(`Boolean(document.querySelector('[data-maintenance-chat] [data-maintenance-about="card"]'))`, 'the chat opens with the open card');
      await cdp.pointerClick('[data-maintenance-box] textarea', 'chat box');
      await cdp.type(`Please put this off until tomorrow and remember: ${rule}`);
      await cdp.press('Enter');
      await until(`document.querySelectorAll('[data-maintenance-change="done"]').length === 2`, 'both changes done in the chat');
      await until(`!document.querySelector('[data-queue-row][data-card-id=${q(target.id)}]')`, 'the put-off card leaves the Inbox at once');
      equal(synthetic.store.getCardById(target.id)?.status, 'snoozed', 'the server snoozed the card');
      check(!(await text('[data-maintenance-done]')).includes('`spring-release`'), 'done line shows the card title without raw backticks');
      await cdp.click('[data-maintenance-change="done"] [data-maintenance-undo]', 'Undo put-off');
      await until(`Boolean(document.querySelector('[data-maintenance-change="undone"]')) && Boolean(document.querySelector('[data-queue-row][data-card-id=${q(target.id)}]'))`, 'Undo brings the card back at once');
      equal(synthetic.store.getCardById(target.id)?.status, 'open', 'the server reopened the card');
      // The remembered line opens Settings at "What your plan knows about your work".
      await cdp.click('[data-maintenance-change="done"] button:not([data-maintenance-undo])', 'Remembered link');
      await until(`document.querySelector('[data-settings-remembered]')?.innerText.includes(${q(rule)})`, 'Settings shows the remembered sentence');
      await cdp.click('[data-settings-remembered] [data-remembered-remove]', 'Remove remembered sentence');
      await until(`Boolean(document.querySelector('[data-nothing-remembered]'))`, 'the remembered sentence is removed');
      await cdp.click('[data-maintenance-new]', 'New chat');
      await until(`Boolean(document.querySelector('[data-maintenance-empty]'))`, 'a new chat is empty');
      // An answer longer than its window, with the task for an agent at its end.
      const task = ['Bring the price list up to date:', ...Array.from({ length: 40 }, (_, n) => `- Look at **plant ${n + 1}** <!-- in the shop -->`)].join('\n');
      const say = Array.from({ length: 40 }, (_, n) => `Line ${n + 1} about the shop.`).join('\n\n');
      readMaintenance = async () => ({ data: { say, changes: [], look: [], options: [], agent: task, opens: [] } });
      await cdp.pointerClick('[data-maintenance-box] textarea', 'chat box');
      await cdp.type('Bring the price list up to date');
      await cdp.press('Enter');
      await until(`Boolean(document.querySelector('[data-maintenance-question="open"]'))`, 'the agent asks before it starts one in T3');
      equal(await js(`document.querySelector('[data-maintenance-task] [data-as-written]').textContent`), task, 'the task stands there as it was written');
      const inTalk = (selector) => `(() => {
        const box = document.querySelector('[data-maintenance-chat] [role="region"]').getBoundingClientRect();
        const it = document.querySelector(${q(`[data-maintenance-chat] ${selector}`)}).getBoundingClientRect();
        return it.top >= box.top - 1 && it.bottom <= box.bottom + 1;
      })()`;
      await until(inTalk('[data-maintenance-question]'), 'the end of a long answer stands in sight');
      await browser.navigate(synthetic.baseUrl);
      await until(`Boolean(document.querySelector('[data-maintenance-question="open"]')) && ${inTalk('[data-maintenance-question]')}`, 'the chat opens with its newest line in sight');
      const { x, y } = await js(`(() => { const box = document.querySelector('[data-maintenance-chat] [role="region"]').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -20_000 });
      await until(inTalk('[data-chat-side="out"]'), 'the wheel brings the first words of a long talk into sight');
      const toLatest = '[data-maintenance-chat] [data-jump-to-latest] button';
      await until(`Boolean(document.querySelector('${toLatest}'))`, 'a button leads to the newest line');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 20_000 });
      await until(`!document.querySelector('${toLatest}') && ${inTalk('[data-maintenance-question]')}`, 'back at the end in one step, the button is gone');
      await cdp.click('[data-maintenance-new]', 'New chat');
      await until(`Boolean(document.querySelector('[data-maintenance-empty]'))`, 'a new chat after the long talk');
      // Both chats from before stay, and open from a list.
      const rows = `[...document.querySelectorAll('[data-maintenance-previous]')]`;
      await cdp.click('[data-maintenance-chats]', 'Previous chats');
      await until(`${rows}.length === 2`, 'the list has both chats');
      equal(await js(`${rows}.map((row) => row.getAttribute('data-maintenance-previous'))`), ['asks', 'rests'], 'the newest first, and it says that it asks');
      await cdp.press('Escape');
      await until(`Boolean(document.querySelector('[data-maintenance-empty]'))`, 'Escape leads back to the open chat');
      await cdp.click('[data-maintenance-chats]', 'Previous chats');
      await until(`${rows}.length === 2`, 'the list again');
      await cdp.click('[data-maintenance-previous="rests"] [data-maintenance-open]', 'the first chat');
      await until(`document.querySelectorAll('[data-maintenance-change]').length === 2`, 'the first chat stands there with its lines');
      await cdp.click('[data-maintenance-change="done"] [data-maintenance-undo]', 'Undo in a chat from before');
      await until(`document.querySelectorAll('[data-maintenance-change="undone"]').length === 2`, 'its Undo still works');
      await cdp.click('[data-maintenance-chats]', 'Previous chats');
      await until(`${rows}.length === 1`, 'only the long talk is in the list, for the empty chat was not kept');
      await cdp.click('[data-maintenance-delete]', 'Delete chat');
      await until(`${rows}.length === 0 && !document.querySelector('[data-maintenance-chats]')`, 'a deleted chat is gone, and with the last one its button');
      await until(`[...document.querySelectorAll('button')].some((one) => one.innerText.trim() === 'Undo' && !one.closest('[data-maintenance-chat]'))`, 'the notice has Undo');
      await js(`[...document.querySelectorAll('button')].find((one) => one.innerText.trim() === 'Undo' && !one.closest('[data-maintenance-chat]')).click()`);
      await until(`Boolean(document.querySelector('[data-maintenance-chats]'))`, 'Undo brings the chat back');
      await cdp.press('Escape');
      await until(`!document.querySelector('[data-maintenance-chat]')`, 'chat closed');
      synthetic.store.updateCardStatus(target.id, 'done', { resolutionNote: 'smoke_cleanup' });
    });

    await section('long answers fit their buttons and their questions', async () => {
      const card = longAnswerCard(synthetic.store);
      await browser.navigate(synthetic.baseUrl);
      await goTo('inbox');
      await openCard(card.id);
      const offered = '[data-decision-row] [data-choice-button^="offered:"]';
      const labels = card.items.flatMap((item) => item.words.map(({ label }) => label));
      for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 760 }, { width: 390, height: 844, mobile: true }]) {
        await cdp.setViewport(viewport);
        if (!(await count(offered))) await openCard(card.id);
        await until(`document.querySelectorAll(${q(offered)}).length === ${labels.length}`, 'all offered answers');
        const visible = await js(`Array.from(document.querySelectorAll(${q(offered)}), (button) => {
          const row = button.closest('[data-decision-row]').getBoundingClientRect();
          const box = button.getBoundingClientRect();
          if (!box.width || box.left < row.left || box.right > row.right || button.scrollWidth > button.clientWidth) return null;
          return button.innerText.replace(/\\s+Recommended$/, '');
        })`);
        equal(visible, labels, `each answer fits at ${viewport.width}px`);
      }
    });

    await section('without a list there is no Flow', async () => {
      await cdp.setViewport({ width: 390, height: 844, mobile: true });
      await browser.navigate(`${synthetic.baseUrl}/?view=flow`);
      await until(`document.querySelectorAll('[data-queue-row]').length > 0`, 'the link leads to Needs you');
      equal(await js(`[...document.querySelectorAll('[data-nav]')].filter((n) => n.getClientRects().length > 0).map((n) => n.dataset.nav).join()`),
        'inbox,workstreams,comms,health,settings', 'the bar of a phone has its five places');
      // The other pages are loaded ahead by then
      await until(`performance.getEntriesByType('resource').some(({ name }) => /CommsView/.test(name))`, 'the other pages came ahead');
      await cdp.press('k', { meta: true });
      await until(`document.activeElement?.getAttribute('aria-label') === 'Search'`, 'search without a list');
      await cdp.type('postage');
      await closeWindow();
      await until(`!document.querySelector('[aria-label="Command palette"]')`, 'search closed');
      equal(await js(`performance.getEntriesByType('resource').filter(({ name }) => /api.flow|assets.(flow-|Flow|point-results)/.test(name)).map(({ name }) => name)`), [], 'nothing of Flow is asked for');
    });

    await section('Done twice closes both days of one card', async () => {
      // Leave only these two rows, so the second one opens when the first goes.
      const open = synthetic.store.listCards('open');
      for (const other of open) synthetic.store.updateCardStatus(other.id, 'done', { resolutionNote: 'test_done' });
      const items = ['Which colour?', 'Which size?'].map((ask, index) => ({
        itemNumber: index + 1, ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null,
        deadlineAt: new Date(Date.now() + (index ? 5 : -3) * 86_400_000).toISOString(),
      }));
      const { card } = synthetic.store.upsertCard({
        ...open[0], id: undefined, fingerprint: 'e2e_boxes', kind: 'decision', workspace: 'ws-alpha', priority: 'urgent',
        title: 'Boxes for the shop', summary: 'Which boxes?', body: 'Two orders for boxes', items, status: 'open', recommendedDefault: null,
        threadId: 'thread-e2e-boxes', threadTitle: 'Choose boxes', askMessageId: 'message-boxes', sourceRef: null,
        askCreatedAt: new Date().toISOString(), metadata: {},
      });
      await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
      await browser.navigate(synthetic.baseUrl);
      const rows = `document.querySelectorAll('[data-queue-row][data-card-id="${card.id}"]').length`;
      await until(`${rows} === 2 && document.querySelector('[data-card-detail]')?.dataset.cardId === ${q(card.id)}`, 'both days in the list and the card open');
      await cdp.press('e');
      await until(`${rows} === 1`, 'the other day opens');
      await cdp.press('e');
      await until(`${rows} === 0`, 'the second Done works at once');
      equal(synthetic.store.getCardById(card.id).status, 'done', 'both days closed');
    });

    // A second made-up computer, whose Dusk reads the list of a made-up shop
    const { flowShop } = await import('../packages/shared/src/__tests__/fixtures/flow-shop.ts');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-flow-'));
    const file = path.join(folder, 'flow.json');
    /** The steps have the longest names that a list may bring. */
    const writeList = (change = (list) => list) => fs.writeFileSync(file, JSON.stringify({ version: 1, ...change(flowShop(Date.now())), threads: { lead: 'thread-e2e-1', store: 'thread-e2e-2' } })
      .replaceAll('"Live"', '"Live and seen to work"'));
    writeList();
    const shop = await bootSyntheticApp({ flowFile: file });
    try {
      const row = (id) => `[data-flow-entry="entry:${id}"]`;
      const field = '[data-flow-dock] textarea';
      const boxHas = (words) => `document.querySelector(${q(field)})?.value === ${q(words)}`;
      const answers = () => requestsTo('/api/flow/answers').map(({ body }) => body);
      /** A new list from the program. */
      const bring = async (change) => {
        writeList(change);
        await shop.sync.flow.start(false);
      };
      /** One point of the list, changed or gone. */
      const withPoint = (id, change) => (list) => ({ ...list, points: list.points.flatMap((point) => (point.id === id ? change(point) ?? [] : point)) });
      const flowAt = async (viewport) => {
        await cdp.setViewport(viewport);
        await browser.navigate(`${shop.baseUrl}/?view=flow`);
        await until(`Boolean(document.querySelector('[data-flow-scroll]'))`, 'the page of Flow');
      };
      const openStuck = async (part) => {
        await cdp.click(`[data-flow-line="part:${part}"] [data-state="stuck"]`, `what is stuck in ${part}`);
        await until(`document.querySelectorAll('[data-flow-line="part:${part}"] [data-flow-entry]').length > 0`, 'its rows');
      };
      const openAsked = async () => {
        await openStuck('cart');
        await cdp.click(row('cart-12'), 'the point with a question');
        await until(`Boolean(document.querySelector('[data-flow-card="cart-12"] [data-flow-answer="Both"]'))`, 'its card with the answers');
      };
      /** What stands at the top for answers and words whose question is not asked any more. */
      const line = '[data-flow-left]';
      const lineInEachView = async (says) => {
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844, mobile: true }]) {
          await flowAt(viewport);
          for (const view of ['Master documents', 'Planned to live', 'Open changes']) {
            await cdp.selectTab(view, '[data-flow-page]');
            await until(`document.querySelector('[data-flow-page] [role="tab"][aria-selected="true"]')?.textContent.includes(${q(view)}) && document.querySelector(${q(line)})?.innerText.startsWith(${q(says)})`, `the line in ${view} at ${viewport.width}px`);
          }
          await noOverflow(`the line at ${viewport.width}px`);
        }
      };
      /** A card takes no press in its first moment, because that may be the second one of a double click. */
      const answer = async (label) => {
        await sleep(800);
        await cdp.click(`[data-flow-answer="${label}"]`, `the answer ${label}`);
      };

      await section('Flow shows the list, and keeps what is open and typed when a new one comes', async () => {
        await flowAt({ width: 1440, height: 900 });
        check((await text('.flow-says')).startsWith('11 points are stuck.'), 'the page says what is stuck');
        equal(await count(line), 0, 'and has no line for answers or words that are left over');
        await openAsked();
        await cdp.click(field, 'the field');
        await focusOn(field);
        await cdp.send('Input.insertText', { text: 'Send a copy.' });
        await until(boxHas('Send a copy.'), 'the words are in the field');
        await bring(withPoint('cart-17', (point) => ({ ...point, title: 'A cart is kept for a month' })));
        await until(`document.querySelector(${q(row('cart-17'))})?.innerText.includes('for a month')`, 'the new list is on the page');
        check(await js(`Boolean(document.querySelector('[data-flow-card="cart-12"]')) && ${boxHas('Send a copy.')}`), 'the card is open with the words');
        equal(await js(`document.activeElement === document.querySelector(${q(field)})`), true, 'the keyboard is where it was');
      });

      await section('an answer from Flow goes out once, and Undo takes it back', async () => {
        await answer('Both');
        await until(`document.querySelector(${q(row('cart-12'))})?.innerText.includes('Answered')`, 'the row says so at once');
        await cdp.clickText('Undo');
        await until(`Boolean(document.querySelector('[data-flow-card="cart-12"] [data-flow-answer="Both"]')) && ${boxHas('Send a copy.')}`, 'Undo leads back to the question with the words');
        equal(await js(`document.querySelector(${q(row('cart-12'))}).innerText.includes('Answered')`), false, 'the row waits again');
        await answer('Both');
        const sent = () => shop.sentMessages().filter(({ text }) => text.includes('Whose address is on the bill?'));
        for (let i = 0; i < 200 && sent().length === 0; i += 1) await sleep(50);
        equal(sent().map(({ threadId }) => threadId), ['thread-e2e-1'], 'it went to its thread once');
        check(sent()[0].text.includes('Both') && sent()[0].text.includes('Send a copy.'), 'with the answer and the words');
        check(answers().every(({ asRead }) => /^[0-9a-f]{64}$/.test(asRead)), 'each press identifies the question on screen');
        equal(answers().map(({ ask, answer, words }) => [ask, answer, words]), [['ask-12', 'Both', 'Send a copy.'], ['ask-12', 'Both', 'Send a copy.']], 'one request for each press');
        // Another page load shows the same
        await flowAt({ width: 1440, height: 900 });
        await openStuck('cart');
        await until(`document.querySelector(${q(row('cart-12'))})?.innerText.includes('Answered')`, 'every window shows it');
        equal(await js(`performance.getEntriesByType('resource').filter(({ name }) => /history|conversation|timeline/i.test(name) && name.includes('/api/')).map(({ name }) => name)`), [], 'nothing asks T3 for a conversation');
      });

      await section('a double click answers one question of Flow, and Undo goes away with the answer', async () => {
        await flowAt({ width: 1440, height: 900 });
        const before = answers().length;
        // Two standard questions, one after the other, with the same buttons
        await bring((list) => ({ ...list, points: list.points.map((point) => (['cart-14', 'cart-17'].includes(point.id) ? { ...point, why: { reason: 'Tests are red' } } : point)) }));
        await openStuck('cart');
        await cdp.click(row('cart-14'), 'the first of the two');
        await until(`Boolean(document.querySelector('[data-flow-card="cart-14"] [data-flow-answer="Repair and test again"]'))`, 'its standard question');
        await sleep(800);
        const at = await js(`(() => { const r = document.querySelector('[data-flow-answer="Repair and test again"]').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
        // By the clock of the person, also when the page is busy with the first one
        const clicks = [];
        for (const clickCount of [1, 2]) {
          for (const type of ['mousePressed', 'mouseReleased']) clicks.push(cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount }));
          await sleep(100);
        }
        await Promise.all(clicks);
        await until(`Boolean(document.querySelector('[data-flow-card="cart-17"] [data-flow-answer="Repair and test again"]'))`, 'the next question stands there');
        const spot = await js(`Boolean(document.elementFromPoint(${at.x}, ${at.y})?.closest('[data-flow-answer="Repair and test again"]'))`);
        check(spot, 'its button is under the pointer');
        // The pointer rests on the notice, whose time stands still by that
        const undo = `[...document.querySelectorAll('button')].find((one) => one.innerText.trim() === 'Undo')`;
        await until(`Boolean(${undo})`, 'the notice offers Undo');
        const over = await js(`(() => { const r = ${undo}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...over });
        const sent = () => shop.sentMessages().filter(({ text }) => text.includes('Repair and test again'));
        for (let i = 0; i < 200 && sent().length === 0; i += 1) await sleep(50);
        await until(`!${undo}`, 'Undo went away with the answer');
        equal(sent().length, 1, 'one message went out');
        equal(answers().slice(before).map(({ entry, answer }) => [entry, answer]), [['cart-14', 'Repair and test again']], 'and one request');
      });

      await section('Flow keeps the question under the fingers of somebody who types', async () => {
        await bring();
        await flowAt({ width: 1440, height: 900 });
        const before = answers().length;
        const card = '[data-flow-card="pay-4"]';
        const inField = `document.activeElement === document.querySelector(${q(field)})`;
        const asked = async () => (await text(`${card} [data-flow-question] h3`)).trim();
        const typing = async (words) => {
          await openStuck('pay');
          await cdp.click(row('pay-4'), 'a point with a question');
          await until(`Boolean(document.querySelector(${q(field)}))`, 'its field');
          await focusOn(field);
          await cdp.send('Input.insertText', { text: words });
          await until(boxHas(words), 'the first words');
        };
        const old = 'Up to which sum may a payment wait for the network?';
        await typing('Ask Dana ');
        await bring(withPoint('pay-4', (point) => ({ ...point, ask: { ...point.ask, id: 'ask-50', question: 'Who may let a payment wait?' } })));
        await until(`Boolean(document.querySelector('[data-flow-held="changed"]'))`, 'a line says that it has changed');
        await cdp.send('Input.insertText', { text: 'Reyes first.' });
        check(await js(`${boxHas('Ask Dana Reyes first.')} && ${inField}`), 'the sentence goes on in its field');
        equal(await asked(), old, 'under the question that they read');
        await cdp.press('Enter');
        await until(`!document.querySelector('[data-flow-held]') && ${boxHas('Ask Dana Reyes first.')} && ${inField}`, 'Enter shows it as it is now, with the words and the keyboard in its field');
        equal(await asked(), 'Who may let a payment wait?', 'the new question');
        await cdp.press('Enter');
        equal(answers().length, before, 'nothing went out, also not with a second Enter');
        await sleep(800);
        await cdp.press('Enter');
        await until(`document.querySelector(${q(row('pay-4'))})?.innerText.includes('Answered')`, 'a later one sends it');
        await cdp.clickText('Undo');
        await until(boxHas('Ask Dana Reyes first.'), 'Undo leads back');
        equal(answers().slice(before).map(({ ask, words }) => [ask, words]), [['ask-50', 'Ask Dana Reyes first.']], 'to the new question');

        // The whole point goes. A digit is a letter of the sentence, and opens no other page
        await focusOn(field);
        await bring(withPoint('pay-4', () => null));
        await until(`Boolean(document.querySelector('[data-flow-held="gone"]'))`, 'a line says that it is gone');
        await cdp.press('4');
        await cdp.press('Enter');
        equal(await js(`[document.querySelector(${q(field)})?.value.replace('4', ''), document.querySelector(${q(field)})?.value.length, ${inField}]`), ['Ask Dana Reyes first.', 22, true], 'the field stays with every letter');
        await sleep(300);
        equal(answers().length, before + 1, 'and sends nothing');
        equal(await count(line), 0, 'no line for words that stand in an open card');
        await cdp.click('[data-flow-card] [aria-label="Close"]', 'the card closes');
        await cdp.clickText('See it', line);
        await until(`document.querySelector('[data-flow-lost="ask:ask-50?"]')?.innerText.includes('Reyes first.')`, 'then the line leads to them');
        await cdp.clickText('Delete', '[data-flow-lost]');
        await until(`!document.querySelector(${q(line)})`, 'until they are deleted');
      });

      await section('an answer that came back leads to its words, also when its question is gone', async () => {
        await bring();
        await flowAt({ width: 1440, height: 900 });
        await openStuck('orders');
        await cdp.click(row('orders-23'), 'a point with a question');
        await until(`Boolean(document.querySelector(${q(field)}))`, 'its field');
        await focusOn(field);
        await cdp.send('Input.insertText', { text: 'Harbour Lane pays its own.' });
        await answer('The buyer');
        await until(`[...document.querySelectorAll('button')].some((one) => one.innerText.trim() === 'Undo')`, 'the notice');
        await bring(withPoint('orders-23', () => null));
        await until(`!document.querySelector(${q(row('orders-23'))})`, 'the point is gone');
        await cdp.clickText('Undo');
        await until(`document.querySelector('[data-flow-lost="ask:ask-14?"]')?.innerText.includes('Harbour Lane pays its own.')`, 'a card shows the words');
        check((await text('[data-flow-lost]')).includes('ask-14 is not in the list any more'), 'and says that the question is gone');
        await cdp.press('Escape');
        await until(`!document.querySelector('[data-flow-card]')`, 'Escape closes it');

        // Nobody presses Undo, and the server finds that the question is gone. Its state brings the answer back
        await bring();
        await openStuck('stock');
        await cdp.click(row('stock-8'), 'a point with a standard question');
        await until(`Boolean(document.querySelector('[data-flow-card="stock-8"]'))`, 'its card');
        await answer('Repair and test again');
        await openStuck('accounts');
        await cdp.click(row('accounts-3'), 'another one');
        await until(`Boolean(document.querySelector(${q(field)}))`, 'its field');
        await focusOn(field);
        await cdp.send('Input.insertText', { text: 'Keep the invoices of Northwind.' });
        await answer('Leave it for now');
        await bring((list) => ({ ...list, points: list.points.filter(({ id }) => !['accounts-3', 'stock-8'].includes(id)) }));
        const openIt = `[...document.querySelectorAll('button')].some((one) => one.innerText.trim() === 'Open')`;
        for (let i = 0; i < 200 && !(await js(openIt)); i += 1) await sleep(50);
        check(await js(`document.body.innerText.includes('Your answer did not get through')`), 'a notice says that it did not get through');
        const came = async () => (await js(`fetch('/api/snapshot').then((r) => r.json()).then(({ flow }) => flow.answers.filter(({ state }) => state === 'back').length)`));
        for (let i = 0; i < 200 && (await came()) < 2; i += 1) await sleep(50);
        // Another browser that opens Dusk days later hears of both in one notice
        await cdp.setViewport({ width: 390, height: 844, mobile: true });
        await browser.navigate(`${shop.baseUrl}/api/health`);
        await js(`localStorage.removeItem('ci.flow.told')`);
        await browser.navigate(`${shop.baseUrl}/?view=flow`);
        await until(`document.body.innerText.includes('2 of your answers did not get through')`, 'one notice for both');
        await cdp.clickText('Open');
        await until(`document.querySelector('[data-flow-lost^="entry:accounts-3?"]')?.innerText.includes('Keep the invoices of Northwind.')`, 'and leads to the words');
        check((await text('[data-flow-lost^="entry:accounts-3?"]')).includes('Leave it for now'), 'with the answer');
        equal(shop.sentMessages().filter(({ text }) => text.includes('Northwind')).length, 0, 'nothing went out');
        await bring();
        await cdp.clickText('Open the question', '[data-flow-lost^="entry:accounts-3?"]');
        await until(`document.querySelector('[data-flow-card="accounts-3"]') && ${boxHas('Keep the invoices of Northwind.')}`, 'it has the words in its field');
        await js(`(history.back(), true)`);
        await until(`Boolean(document.querySelector('[data-flow-lost^="entry:accounts-3?"]'))`, 'Back leads to the answers that came back');
        await js(`(history.back(), true)`);
        await until(`!document.querySelector('[data-flow-card]') && Boolean(document.querySelector('[data-flow-page]'))`, 'and then to the page');
        equal(await count(line), 0, 'no line while both are asked');

        // Days later no notice tells of them, and the questions are gone
        await bring((list) => ({ ...list, points: list.points.filter(({ id }) => !['accounts-3', 'stock-8'].includes(id)) }));
        await lineInEachView('2 of your answers did not get through.');
        check(!(await js(openIt)), 'without a notice');
        await cdp.clickText('See them', line);
        const lost = (id) => `[data-flow-lost^="entry:${id}?"]`;
        await until(`document.querySelector(${q(lost('accounts-3'))})?.innerText.includes('Keep the invoices of Northwind.')`, 'it leads to the words');
        for (const id of ['accounts-3', 'stock-8']) {
          await cdp.clickText('Delete', lost(id));
          await until(`!document.querySelector(${q(lost(id))})`, 'Delete takes one away');
        }
        await until(`!document.querySelector(${q(line)}) && !document.querySelector('[data-flow-card]')`, 'and then the line');
        await flowAt({ width: 1440, height: 900 });
        equal(await came(), 2, 'the server still shows them');
        equal(await count(line), 0, 'this browser does not, also after it loads again');
      });

      await section('the box about an answer that came back has no notice on top of it', async () => {
        await bring();
        await flowAt({ width: 1024, height: 677 });
        const box = `document.querySelector('[data-flow-card="orders-23"] .flow-notice[data-bad]')?.innerText.includes('Harbour Lane pays half.')`;
        const notice = `document.querySelector('[data-slot="toast-region"]')?.innerText.includes('did not get through')`;
        await openStuck('orders');
        await cdp.click(row('orders-23'), 'a point with a question');
        await until(`Boolean(document.querySelector(${q(field)}))`, 'its field');
        await focusOn(field);
        await cdp.send('Input.insertText', { text: 'Harbour Lane pays half.' });
        await answer('The buyer');
        // The agent suggests something else by now, so the answer comes back while its card is open
        if (!(await js(`Boolean(document.querySelector('[data-flow-card="orders-23"]'))`))) await cdp.click(row('orders-23'), 'the point again');
        const changed = withPoint('orders-23', (point) => ({ ...point, ask: { ...point.ask, advice: 'The buyer, for every return.' } }));
        await bring(changed);
        for (let i = 0; i < 200 && !(await js(box)); i += 1) await sleep(50);
        check(await js(box), 'the open card says what became of the answer');
        await sleep(600);
        check(!(await js(notice)), 'and no notice lies over it');

        // Whoever has another page open gets the notice, until they open the question. It stands for 12 seconds, so a
        // machine that needs most of them to open the card shows nothing, and starts again
        let boxAt = 0;
        let stood = Infinity;
        for (let tries = 0; tries < 3 && stood > 8000; tries += 1) {
          await browser.navigate(`${shop.baseUrl}/api/health`);
          const id = await js(`fetch('/api/snapshot').then((r) => r.json()).then(({ flow }) => {
            const { id } = flow.answers.find(({ ask }) => ask === 'ask-14');
            const told = JSON.parse(localStorage.getItem('ci.flow.told') ?? '{}');
            delete told[id];
            localStorage.setItem('ci.flow.told', JSON.stringify(told));
            return id;
          })`);
          await browser.navigate(`${shop.baseUrl}/?view=flow`);
          await until(notice, 'the notice on the page of Flow');
          const toldAt = await js(`JSON.parse(localStorage.getItem('ci.flow.told'))[${q(id)}]`);
          await openStuck('orders');
          await cdp.click(row('orders-23'), 'the point with the box');
          await until(box, 'the box');
          boxAt = Date.now();
          stood = boxAt - toldAt;
        }
        check(stood <= 8000, `the card opens while the notice has time left, after ${stood} ms`);
        await until(`!(${notice})`, 'the notice goes away once the box is there');
        check(Date.now() - boxAt < 4000, 'and not only because its time was up');
      });

      await section('words for a question of Flow that is gone have a line that leads to them', async () => {
        await bring();
        await flowAt({ width: 1440, height: 900 });
        await cdp.click('[data-flow-line="part:orders"] .flow-line-asks', 'what is asked about the part');
        await cdp.click('[data-flow-entry="ask:ask-31"]', 'the question about all of it');
        await until(`Boolean(document.querySelector(${q(field)}))`, 'its field');
        await focusOn(field);
        await cdp.send('Input.insertText', { text: 'Leave the ones for Harbour Lane.' });
        await cdp.click('[data-flow-card] [aria-label="Close"]', 'the card closes');
        equal(await count(line), 0, 'no line while it is asked');
        await bring((list) => ({ ...list, products: list.products.map((product) => ({ ...product, parts: product.parts.map(({ asks: _, ...part }) => part) })) }));
        await lineInEachView('You wrote something for a question that is not in the list any more.');
        await cdp.clickText('See it', line);
        await until(`document.querySelector('[data-flow-lost="ask:ask-31?"]')?.innerText.includes('Leave the ones for Harbour Lane.')`, 'it leads to the words');
        await cdp.clickText('Delete', '[data-flow-lost]');
        await until(`!document.querySelector(${q(line)}) && !document.querySelector('[data-flow-card]')`, 'Delete takes them and the line away');
        await flowAt({ width: 1440, height: 900 });
        equal(await count(line), 0, 'also after the page loads again');
      });

      await section('words for one question of Flow never go out with an answer to the next', async () => {
        const red = (reason) => withPoint('cart-17', (point) => ({ ...point, why: { reason } }));
        await bring((list) => ({ ...red('Tests are red')(list), questions: [...list.questions, { reason: 'Nobody has looked', question: 'Shall somebody look at it today?', answers: [{ label: 'Yes, today' }] }] }));
        await flowAt({ width: 1440, height: 900 });
        const before = answers().length;
        await openStuck('cart');
        await cdp.click(row('cart-17'), 'a point with a standard question');
        await until(`Boolean(document.querySelector(${q(field)}))`, 'its field');
        await focusOn(field);
        await cdp.send('Input.insertText', { text: 'Leave the old test out.' });
        await cdp.click('[data-flow-card] [aria-label="Close"]', 'the card closes');
        await bring((list) => ({ ...red('Nobody has looked')(list), questions: [...list.questions, { reason: 'Nobody has looked', question: 'Shall somebody look at it today?', answers: [{ label: 'Yes, today' }] }] }));
        await until(`document.querySelector('[data-flow-line="part:cart"]').innerText.includes('Nobody has looked')`, 'the new reason');
        await cdp.click(row('cart-17'), 'the point again');
        await until(`document.querySelector('[data-flow-card="cart-17"]')?.innerText.includes('Leave the old test out.')`, 'the words stand beside the new question');
        check(await js(boxHas('')), 'and not in its field');
        await answer('Yes, today');
        for (let i = 0; i < 100 && answers().length === before; i += 1) await sleep(50);
        equal(answers().slice(before).map(({ entry, reason, answer, words }) => [entry, reason, answer, words]), [['cart-17', 'Nobody has looked', 'Yes, today', undefined]], 'the answer goes out without them');
      });

      await section('nothing that a new list has no more goes on to hide rows of Flow', async () => {
        await bring();
        await flowAt({ width: 1440, height: 900 });
        const rows = `document.querySelectorAll('[data-flow-line="part:cart"] [data-flow-entry]').length`;
        await openStuck('cart');
        equal(await js(rows), 3, 'all three');
        await cdp.selectTab('Waits for another change 1', '[data-flow-page]');
        await until(`${rows} === 1`, 'only that reason');
        await bring(withPoint('cart-14', (point) => ({ ...point, why: { reason: 'Tests are red' } })));
        await until(`${rows} === 3`, 'all of them again');

        await cdp.selectTab('Open changes', '[data-flow-page]');
        await cdp.click('.flow-switch [role="switch"]', 'only those it gave up on');
        await until(`document.querySelector('[data-flow-line="group:small"] .flow-group-count').innerText.trim() === '2'`, 'two of three');
        await bring((list) => ({ ...list, changes: list.changes.map(({ gaveUp: _, ...change }) => change) }));
        await until(`!document.querySelector('.flow-switch') && document.querySelector('[data-flow-line="group:small"] .flow-group-count').innerText.trim() === '3'`, 'all three without the switch');
      });

      await section('Back on a phone closes the point that a question of Flow names, and then the question', async () => {
        await bring(withPoint('cart-12', (point) => ({ ...point, ask: { ...point.ask, id: 'ask-60', question: 'Whose address is on the bill? It is for cart-14.' } })));
        await flowAt({ width: 390, height: 844, mobile: true });
        await openStuck('cart');
        await cdp.click(row('cart-12'), 'the point with a question');
        await cdp.click('[data-flow-card="cart-12"] .flow-named button', 'the point it names');
        await until(`Boolean(document.querySelector('[data-flow-card="cart-14"]'))`, 'its card lies on top');
        await js(`(history.back(), true)`);
        await until(`!document.querySelector('[data-flow-card="cart-14"]')`, 'Back closes it');
        check(await js(`Boolean(document.querySelector('[data-flow-card="cart-12"]'))`), 'the question is still open');
        await js(`(history.back(), true)`);
        await until(`!document.querySelector('[data-flow-card]') && Boolean(document.querySelector('[data-flow-page]'))`, 'and then the question');
        await bring();
      });

      await section('Flow works with the keyboard alone', async () => {
        await flowAt({ width: 1100, height: 760 });
        await focusOn('[data-flow-line="part:pay"] [data-state="stuck"]');
        await cdp.press('Enter');
        await until(`Boolean(document.querySelector(${q(row('pay-4'))}))`, 'the color opened');
        await focusOn(row('pay-4'));
        await cdp.press('Enter');
        await until(`Boolean(document.activeElement?.closest('[data-flow-card="pay-4"]'))`, 'the card has the keyboard');
        await cdp.press('Escape');
        await until(`document.activeElement === document.querySelector(${q(row('pay-4'))})`, 'Escape leads back to the row');
        await cdp.press('4');
        await until(`!document.querySelector('[data-flow-page]')`, 'another page');
        await cdp.press('6');
        await until(`Boolean(document.querySelector('[data-flow-page]'))`, 'key 6 leads back to Flow');
      });

      await section('search opens a point far down a folded part and its address opens the card on a phone', async () => {
        const id = 'post-31 & café+日';
        const title = 'Show `postage` before <checkout> & payment';
        const card = `document.querySelector('[data-flow-card]')?.dataset.flowCard === ${q(id)}`;
        const point = `new URL(location.href).searchParams.get('point')`;
        const parcels = Array.from({ length: 100 }, (_, n) => ({ id: `parcel-${n}`, part: 'cart', title: `Parcel ${n}`, state: 'built' }));
        await bring((list) => ({ ...list, points: [...list.points, ...parcels, { id, part: 'cart', title, state: 'built' }] }));
        await flowAt({ width: 1440, height: 900 });
        await cdp.selectTab('Open changes', '[data-flow-page]');
        await cdp.press('k', { meta: true });
        await until(`document.activeElement?.getAttribute('aria-label') === 'Search'`, 'search from another tab');
        await cdp.type('post-31');
        await until(`document.querySelector('[data-palette-result]')?.dataset.paletteResult === ${q('flow-point:' + id)}`, 'the point comes first');
        equal(await js(`document.querySelector('[data-palette-result]').textContent.includes(${q(title)})`), true, 'the title keeps its marks and angle brackets');
        await cdp.press('Enter');
        await until(`${card} && !document.querySelector('[aria-label="Command palette"]')`, 'the card opens');
        await until(`(() => {
          const box = document.querySelector(${q(row(id))})?.getBoundingClientRect();
          const pane = document.querySelector('[data-flow-scroll]').getBoundingClientRect();
          return box && box.top >= pane.top && box.bottom <= pane.bottom;
        })()`, 'the row is in view');
        equal(await js(point), id, 'the link keeps every letter of the ID');
        const href = await js('location.href');
        await cdp.press('Escape');
        await until(`!${point}`, 'closing the card clears its address');
        await cdp.setViewport({ width: 390, height: 844, mobile: true });
        await browser.navigate(href);
        await until(card, 'the address opens the same card on a phone');
        await cdp.press('Escape');
        await until(`!document.querySelector('[data-flow-card]') && history.state?.uiLayer === 1 && !${point}`, 'back to the list without the point in its address');
        await bring();
        await browser.navigate(href);
        await until(`document.body.innerText.includes('no longer in the list') && !!document.querySelector('[data-flow-line]')`, 'the list stays usable after the point goes');
      });

      await section('seven steps with long names fit everywhere', async () => {
        /** The names that are cut, or whose words are broken. */
        const broken = `[...document.querySelectorAll('[data-step-name]')].filter((name) => {
          const words = document.createRange();
          const node = name.firstChild;
          let at = 0;
          return name.scrollWidth > name.clientWidth + 1 || name.textContent.split(' ').some((word) => {
            words.setStart(node, at);
            words.setEnd(node, at += word.length);
            at += 1;
            return words.getClientRects().length > 1;
          });
        }).map((name) => name.textContent)`;
        for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 760 }, { width: 390, height: 844, mobile: true }]) {
          await flowAt(viewport);
          await noOverflow(`Flow at ${viewport.width}px`);
          await openStuck('cart');
          await cdp.click(row('cart-14'), 'a stuck point');
          await until(`document.querySelectorAll('[data-flow-card="cart-14"] [data-step-name]').length === 7`, 'its seven steps');
          equal(await js(broken), [], `the steps of the card at ${viewport.width}px`);
          check((await text('[data-flow-card="cart-14"]')).includes('on the way to “In the test version”'), 'where it is stuck');
          await cdp.press('Escape');
          await until(`!document.querySelector('[data-flow-card]')`, 'the card closed');
          await cdp.selectTab('Planned to live', '[data-flow-page]');
          await until(`document.querySelectorAll('[data-step-name]').length > 7`, 'the steps of each product');
          equal(await js(broken), [], `the steps of the page at ${viewport.width}px`);
          if (viewport.mobile) equal(await js(`[...document.querySelectorAll('[data-nav]')].filter((n) => n.getClientRects().length > 0).length`), 6, 'the bar of a phone has six places');
        }
      });
    } finally {
      await browser.navigate('about:blank');
      await shop.stop();
      fs.rmSync(folder, { recursive: true, force: true });
    }

    // A third one with 81 questions, each with a card in Needs you beside those of the threads
    const many = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-flow-cards-'));
    const manyFile = path.join(many, 'flow.json');
    const writeMany = (change = (list) => list) => {
      const list = flowShop(Date.now());
      const more = Array.from({ length: 75 }, (_, at) => ({ id: `till-${at + 1}`, question: `What does the counter say in case ${at + 1}?`, since: new Date(Date.now() - 26 * 3_600_000).toISOString(), to: 'store', answers: [{ label: 'Say it' }] }));
      list.products[2].parts[1].asks = more;
      fs.writeFileSync(manyFile, JSON.stringify({ version: 1, ...change(list), threads: { lead: 'thread-e2e-1', store: 'thread-e2e-2' } }));
    };
    writeMany();
    const desk = await bootSyntheticApp({ flowFile: manyFile });
    let second;
    try {
      const bring = async (change) => {
        writeMany(change);
        await desk.sync.flow.start(false);
      };
      const field = '[data-flow-dock] textarea';
      const boxHas = (words) => `document.querySelector(${q(field)})?.value === ${q(words)}`;
      const cardOf = (ask) => desk.store.getCardByFingerprint(`flow:${ask}`);
      const rowOf = (ask) => `[data-queue-row][data-card-id="${cardOf(ask).id}"]`;
      const isOpen = (ask) => `(document.querySelector('[data-flow-ask="${ask}"] [data-flow-card]')?.getClientRects().length > 0)`;
      const hasRow = (ask) => `Boolean(document.querySelector(${q(rowOf(ask))}))`;
      const heading = '[data-queue-section-kind="flow"]';
      const isAsked = (number) => `document.querySelector(${q(heading)})?.innerText.replace(/\\s+/g, ' ').trim().toLowerCase() === 'flow ${number}'`;
      const inboxAt = async (viewport) => {
        await cdp.setViewport(viewport);
        await browser.navigate(`${desk.baseUrl}/?view=inbox`);
        await until(`Boolean(document.querySelector('[data-inbox-queue] [role="tab"]'))`, 'the list');
        await cdp.selectTab('Open', '[data-inbox-queue]');
        await until(`Boolean(document.querySelector(${q(heading)}))`, 'the questions of Flow in Needs you');
      };
      const pressRow = async (ask) => {
        await until(hasRow(ask), `the row of ${ask}`);
        await js(`(document.querySelector(${q(rowOf(ask))}).scrollIntoView({ block: 'center' }), true)`);
        await cdp.click(rowOf(ask), `the row of ${ask}`);
      };
      const openAsk = async (ask) => {
        await pressRow(ask);
        await until(isOpen(ask), `the card of ${ask}`);
      };
      const typeWords = async (words) => {
        await focusOn(field);
        await cdp.send('Input.insertText', { text: words });
        await until(boxHas(words), 'the words are in the field');
      };
      const answer = async (label) => {
        await sleep(800);
        await cdp.click(`[data-flow-answer="${label}"]`, `the answer ${label}`);
      };
      const WIDE = { width: 1440, height: 900 };
      const PHONE = { width: 390, height: 844, mobile: true };

      await section('81 questions of Flow stand under their own heading after all other cards', async () => {
        for (const viewport of [WIDE, { width: 1100, height: 760 }, PHONE]) {
          await inboxAt(viewport);
          await until(isAsked(81), `the heading counts them at ${viewport.width}px`);
          const asks = await js(`(() => {
            const all = [...document.querySelectorAll('[data-queue-row]')];
            const first = all.findIndex((row) => row.dataset.cardId === ${q(cardOf('ask-14').id)});
            return [first > 0, all.length - first];
          })()`);
          equal(asks, [true, 81], 'the one that waits the longest comes first, after every other card');
          await noOverflow(`Needs you with 81 questions at ${viewport.width}px`);
          check(/^Web shop, Cart and checkout\s+5d\s+Two people can pay for one order$/.test((await text(rowOf('ask-12'))).trim()), 'a row says where, since when and what about');
          equal(await js(`document.querySelector(${q(rowOf('ask-30'))}).querySelector('time')`), null, 'and no time where the list has none');
        }
      });

      await section('a question of Flow is answered right in Needs you, and Undo opens it again with the words', async () => {
        await inboxAt(WIDE);
        await openAsk('ask-12');
        equal(await js(`[...document.querySelectorAll('[data-flow-ask] button')].map((b) => b.getAttribute('aria-label') ?? b.innerText).filter((name) => /^(Close|Hide|Attach|Priority)/.test(name))`), [], 'no way to close, hide, rank or attach');
        await typeWords('Send a copy to Dana Reyes.');
        await answer('Both');
        await until(`!${hasRow('ask-12')} && ${isAsked(80)}`, 'the card leaves the list at the press');
        await until(isOpen('ask-20'), 'and the next one opens');
        await cdp.clickText('Undo');
        await until(`${isOpen('ask-12')} && ${boxHas('Send a copy to Dana Reyes.')} && ${isAsked(81)}`, 'Undo opens it again with the words');
        check(await js(`Boolean(document.querySelector('[data-inbox-list], [data-queue-row]'))`), 'in Needs you');
        await answer('Both');
        const sent = () => desk.sentMessages().filter(({ text }) => text.includes('Whose address is on the bill?'));
        for (let i = 0; i < 200 && sent().length === 0; i += 1) await sleep(50);
        equal(sent().map(({ threadId }) => threadId), ['thread-e2e-1'], 'it went to its thread once');
        check(sent()[0].text.includes('Both') && sent()[0].text.includes('Send a copy to Dana Reyes.'), 'with the answer and the words');
      });

      await section('a closed question of Flow shows what was answered', async () => {
        await bring((list) => ({ ...list, points: list.points.filter(({ id }) => id !== 'cart-12') }));
        await cdp.selectTab('Closed', '[data-inbox-queue]');
        await pressRow('ask-12');
        await until(`(() => { const said = document.querySelector('[data-flow-ask="ask-12"]')?.innerText ?? ''; return ['Whose address is on the bill?', 'Both', 'Send a copy to Dana Reyes.'].every((one) => said.includes(one)); })()`, 'the question, the answer and the words');
        await bring();
      });

      await section('"Not now" puts a question of Flow into Later, and it comes back from there', async () => {
        await inboxAt(WIDE);
        await openAsk('ask-20');
        await cdp.pointerClick('[data-flow-ask] [data-choice-button="hold"]', 'Not now');
        await until(`document.querySelectorAll('[data-not-now]').length > 1 && !document.querySelector('[data-not-now="none"]')`, 'the days, and none without a day');
        await cdp.click('[data-not-now]', 'the first day');
        await until(`!${hasRow('ask-20')} && !${isOpen('ask-20')}`, 'it leaves the list');
        equal(cardOf('ask-20').status, 'snoozed', 'the server has put it off');
        equal(new Date(cardOf('ask-20').snoozedUntil).getHours(), 9, 'until nine in the morning');
        await cdp.selectTab('Later', '[data-inbox-queue]');
        await pressRow('ask-20');
        await until(`document.querySelector('[data-flow-put-off]')?.innerText.includes('You put this off until')`, 'it says until when');
        await cdp.clickText('Bring it back now', '[data-flow-ask]');
        await until(`${isOpen('ask-20')} && ${hasRow('ask-20')} && !document.querySelector('[data-flow-put-off]')`, 'it is open again');
      });

      await section('no key does to a question of Flow what the server refuses', async () => {
        await inboxAt(WIDE);
        await openAsk('ask-14');
        await blurActive();
        const before = browser.requests.filter(({ method }) => method !== 'GET').length;
        for (const key of ['e', 'p', 'x', 'd', 'h', 'o', '1']) await cdp.press(key);
        await sleep(300);
        equal(browser.requests.filter(({ method }) => method !== 'GET').length, before, 'nothing goes out');
        check(await js(isOpen('ask-14')), 'the card is still open');
        await cdp.press('r');
        await until(`document.activeElement === document.querySelector(${q(field)})`, 'R leads to the field');
        await cdp.press('Escape');
      });

      await section('Search, the filter of the list and an alert lead to a question of Flow, and "Select" leaves it out', async () => {
        await inboxAt(WIDE);
        await cdp.press('k', { meta: true });
        await until(`Boolean(document.querySelector('[aria-label="Command palette"]'))`, 'Search');
        await sleep(120);
        await cdp.type('counter say in case 40');
        await until(`document.querySelector('[data-palette-result]')?.innerText.includes('What does the counter say in case 40?')`, 'it finds the question');
        await cdp.press('Enter');
        await until(isOpen('till-40'), 'and opens it');
        await focusOn('[aria-label="Filter queue"]');
        await cdp.type('payments at the counter');
        await until(`document.querySelectorAll('[data-queue-row]').length === 1 && ${hasRow('ask-16')}`, 'the filter finds a question by its place');
        await cdp.press('Enter');
        await until(isOpen('ask-16'), 'and Enter opens it');
        await browser.navigate(`${desk.baseUrl}/?card=${encodeURIComponent(cardOf('ask-31').id)}`);
        await until(isOpen('ask-31'), 'the link of an alert opens its question');
        await cdp.click('[data-select-toggle]', 'Select');
        await until(`Boolean(document.querySelector('[data-batch-bar]')) && !document.querySelector(${q(heading)}) && document.querySelectorAll('[data-queue-row]').length === ${FIXTURE.openCardCount}`, 'only the other cards can be ticked');
        check(await js(isOpen('ask-31')), 'and the open question stays');
        await cdp.click('[data-select-toggle]', 'Select again');
      });

      await section('a question that leaves the list closes its card, and stays while somebody types', async () => {
        const without = (...ids) => (list) => ({ ...list, points: list.points.filter(({ id }) => !ids.includes(id)) });
        await inboxAt(WIDE);
        await openAsk('ask-16');
        await bring(without('pay-4'));
        await until(`!document.querySelector('[data-flow-ask="ask-16"]')`, 'the card closes');
        await waitText('is not in the list of Flow any more', 'and a notice says why');
        await bring();
        await until(hasRow('ask-14'), 'the list');
        await openAsk('ask-14');
        await typeWords('Harbour Lane pays its own.');
        await bring(without('orders-23'));
        await until(`${isOpen('ask-14')} && Boolean(document.querySelector('[data-flow-held="gone"]')) && ${boxHas('Harbour Lane pays its own.')}`, 'it stays with the words and says that it is gone');
        equal(await js(`document.activeElement === document.querySelector(${q(field)})`), true, 'the keyboard is still in the field');
        await bring();
        await until(`${isOpen('ask-14')} && !document.querySelector('[data-flow-held]') && ${boxHas('Harbour Lane pays its own.')}`, 'and goes on when it is asked again');
        await js(`(() => { document.querySelector(${q(field)}).select(); document.execCommand('delete'); return true; })()`);
      });

      await section('a question of Flow shows what is known while the list is on its way', async () => {
        const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
          const { fetch } = window;
          const asked = new Promise((resolve) => { window.letListIn = resolve; });
          window.fetch = async (...request) => {
            if (/^\\/api\\/flow(\\?|$)/.test(String(request[0]))) await asked;
            return fetch(...request);
          };
        }` });
        await inboxAt(WIDE);
        await pressRow('ask-14');
        await until(`document.querySelector('[data-flow-ask="ask-14"] [data-flow-stored]')?.innerText.includes('Who pays the postage of a return?')`, 'the question is there');
        equal(await count('[data-flow-ask] [data-flow-answer], [data-flow-ask] textarea'), 0, 'with nothing to answer');
        await js(`(window.letListIn(), true)`);
        await until(isOpen('ask-14'), 'the card comes with the list');
        await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      });

      await section('one question of Flow in Needs you and on its page, in two windows at once', async () => {
        await inboxAt(WIDE);
        await openAsk('ask-20');
        second = await openBrowser();
        const there = second.cdp;
        await there.setViewport(WIDE);
        await second.navigate(`${desk.baseUrl}/?view=flow`);
        await there.waitFor(`Boolean(document.querySelector('[data-flow-scroll]'))`, 'the page in the second window');
        await there.selectTab('Open changes', '[data-flow-page]');
        const change = '[data-flow-entry="entry:141"]';
        await there.waitFor(`Boolean(document.querySelector('[data-flow-line="group:small"]'))`, 'its group');
        if (!(await there.evalJs(`Boolean(document.querySelector(${q(change)}))`))) await there.click('[data-flow-line="group:small"] button', 'the group');
        await there.click(change, 'its row on the page');
        await there.waitFor(`Boolean(document.querySelector('[data-flow-card="141"] [data-flow-answer="Try again"]'))`, 'its card on the page');
        await answer('Try again');
        await until(`!${hasRow('ask-20')}`, 'it leaves Needs you');
        await there.waitFor(`document.querySelector(${q(change)})?.innerText.includes('Answered')`, 'the page in the other window says so');
        checks += 1;
        await cdp.clickText('Undo');
        await until(`${isOpen('ask-20')} && ${hasRow('ask-20')}`, 'Undo brings it back');
        await there.waitFor(`!document.querySelector(${q(change)})?.innerText.includes('Answered')`, 'on the page as well');
        checks += 1;
        // The other way round
        if (!(await there.evalJs(`Boolean(document.querySelector('[data-flow-card="141"]'))`))) await there.click(change, 'its row on the page');
        await there.waitFor(`Boolean(document.querySelector('[data-flow-card="141"] [data-flow-answer="Close it"]'))`, 'its card on the page');
        await sleep(800);
        await there.click('[data-flow-answer="Close it"]', 'the answer on the page');
        await until(`!${hasRow('ask-20')} && !${isOpen('ask-20')}`, 'it leaves Needs you in the first window');
        equal(second.pageErrors, [], 'no errors in the second window');
      });

      await section('a question of Flow is answered on a phone', async () => {
        await inboxAt(PHONE);
        await openAsk('ask-31');
        await noOverflow('a question of Flow on a phone');
        await cdp.click('[aria-label="Back to Needs you"]', 'the way back');
        await until(`!${isOpen('ask-31')}`, 'the list again');
        await openAsk('ask-31');
        await typeWords('Harbour Lane first.');
        await answer('Go on');
        await until(`!${hasRow('ask-31')}`, 'it leaves the list');
        await until(isOpen('ask-16'), 'the next one opens as after every other card');
        await cdp.clickText('Undo');
        await until(`${isOpen('ask-31')} && ${hasRow('ask-31')} && ${boxHas('Harbour Lane first.')}`, 'Undo opens it again with the words');
        await noOverflow('a question of Flow on a phone after Undo');
      });

      /** What of the text in there stands beside the box that holds it, or is cut without that being meant. */
      const beside = (root) => js(`(() => {
        const top = document.querySelector(${q(root)});
        if (!top) return ['nothing at ' + ${q(root)}];
        const found = [];
        const texts = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          const own = texts.currentNode.parentElement;
          if (!texts.currentNode.data.trim() || !own.getClientRects().length || own.closest('.sr-only, .invisible, [aria-hidden="true"], textarea')) continue;
          const range = document.createRange();
          range.selectNodeContents(texts.currentNode);
          const rects = [...range.getClientRects()].filter(({ width }) => width > 0);
          for (let box = own; box; box = box === top ? null : box.parentElement) {
            const how = getComputedStyle(box);
            if (how.textOverflow === 'ellipsis' || how.display === 'inline') { if (how.textOverflow === 'ellipsis') break; continue; }
            const { left, right, bottom } = box.getBoundingClientRect();
            const isOut = rects.some((rect) => rect.right > right + 1 || rect.left < left - 1);
            const isCut = how.overflowY === 'hidden' && how.webkitLineClamp === 'none' && box !== top && rects.some((rect) => rect.top > bottom);
            if (isOut || isCut) { found.push((isOut ? 'beside ' : 'cut in ') + box.tagName + '.' + box.className + ': ' + texts.currentNode.data.slice(0, 40)); break; }
            if (how.webkitLineClamp !== 'none') break;
          }
        }
        return found;
      })()`);
      const LONG = 'Harbourlane'.repeat(19).slice(0, 200);
      const withLong = (list) => {
        const asked = (ask, id) => ({ ...ask, id, question: `${LONG}? It is about cart-14: ${LONG} <br> \`one\` [two`, advice: LONG, to: LONG, answers: [{ label: LONG, recommended: true }, { label: 'Both' }] });
        const point = (one) => (one.id === 'cart-12' || one.id === 'orders-23' ? { ...one, title: `${LONG} <br> \`one\` [two`, number: LONG.slice(0, 40), why: { reason: LONG, text: LONG }, ask: asked(one.ask, one.id === 'cart-12' ? 'long-1' : 'long-2') }
          : one.id === 'cart-14' ? { ...one, title: LONG } : one);
        const [shop, ...others] = list.products;
        return {
          ...list, from: LONG,
          products: [{ ...shop, name: LONG, steps: shop.steps, asks: shop.asks.map((ask) => asked(ask, ask.id)), parts: shop.parts.map((part) => (part.id === 'cart' ? { ...part, name: LONG } : part)) }, ...others],
          points: list.points.map(point),
          groups: list.groups.map((group) => ({ ...group, name: LONG, advice: LONG })),
          changes: list.changes.map((change) => (change.id === '141' ? { ...change, title: LONG, why: { reason: LONG, text: LONG } } : change)),
        };
      };
      const writeLong = () => {
        const list = withLong(flowShop(Date.now()));
        fs.writeFileSync(manyFile, JSON.stringify({ version: 1, ...list, threads: { lead: 'thread-e2e-1', [LONG]: 'thread-e2e-2' } }));
        return desk.sync.flow.start(false);
      };
      const TITLE = `${LONG} <br> \`one\` [two`;

      await section('a word of 200 letters breaks in every text of a list, and each letter of the list is shown', async () => {
        await writeLong();
        for (const [viewport, ask] of [[WIDE, 'long-1'], [PHONE, 'long-2']]) {
          const at = ` at ${viewport.width}px`;
          await inboxAt(viewport);
          await until(hasRow(ask), 'its row');
          check((await text(rowOf(ask))).includes(TITLE), `the row in Needs you has every letter${at}`);
          equal(await beside('[data-inbox-queue]'), [], `the list of Needs you${at}`);
          for (const id of ['ask-30', ask]) {
            await openAsk(id);
            equal(await beside(`[data-flow-ask="${id}"]`), [], `the card of ${id} in Needs you${at}`);
            if (viewport === PHONE && id !== ask) await cdp.click('[aria-label="Back to Needs you"]', 'the way back');
          }
          const titles = await js(`[...document.querySelectorAll('[data-flow-ask] h2, [data-flow-ask] .flow-full')].map((one) => one.textContent)`);
          equal(titles, [TITLE, TITLE], `the head and "In full" have every letter${at}`);
          await answer(LONG);
          await until(`!${hasRow(ask)}`, 'it leaves the list');
          await until(`document.querySelector('[data-slot="toast-region"]')?.innerText.includes('Sent')`, 'the notice');
          equal(await beside('[data-slot="toast-region"]'), [], `the notice${at}`);
          if (viewport === PHONE) await cdp.click('[aria-label="Back to Needs you"]', 'the way back');
          await cdp.selectTab('Closed', '[data-inbox-queue]');
          await until(hasRow(ask), 'its row in Closed');
          equal(await beside('[data-inbox-queue]'), [], `the list of Closed${at}`);
          await openAsk(ask);
          equal(await beside(`[data-flow-ask="${ask}"]`), [], `the closed card${at}`);
          await noOverflow(`Needs you with long words${at}`);
          for (let i = 0; i < 200 && !desk.sentMessages().some(({ text }) => text.includes(`${ask}, `)); i += 1) await sleep(50);
          if (viewport === PHONE) await cdp.click('[aria-label="Back to Needs you"]', 'the way back');
          await cdp.selectTab('Open', '[data-inbox-queue]');
          check(desk.sentMessages().some(({ text }) => text.includes(`${LONG}? It is about cart-14: ${TITLE}\n${LONG}`)), 'its thread gets every letter too');

          await browser.navigate(`${desk.baseUrl}/?view=flow`);
          for (const [view, line] of [['Master documents', `part:${ask === 'long-1' ? 'cart' : 'orders'}`], ['Planned to live', null], ['Open changes', 'group:small']]) {
            await until(`Boolean(document.querySelector('[data-flow-scroll]'))`, 'the page');
            await cdp.selectTab(view, '[data-flow-page]');
            await sleep(300);
            const press = line === null ? '.flow-between .flow-piece' : line.startsWith('group:') ? `[data-flow-line="${line}"] button` : `[data-flow-line="${line}"] [data-state="stuck"]`;
            if ((await count('.flow-list')) === 0) await cdp.click(press, 'a list');
            await until(`Boolean(document.querySelector('[data-flow-entry]'))`, 'its rows');
            equal(await beside('[data-flow-scroll]'), [], `${view}${at}`);
            await cdp.click(line?.startsWith('group:') ? '[data-flow-entry="entry:141"]' : '[data-flow-entry]', 'a row');
            await until(`Boolean(document.querySelector('[data-flow-card]'))`, 'its card');
            equal(await beside('[data-flow-card]'), [], `a card of ${view}${at}`);
            await noOverflow(`${view} with long words${at}`);
            if (viewport === PHONE) await cdp.click('[aria-label="Back to Flow"]', 'the way back');
          }
        }
      });

      await section('what the list has no more of still breaks a long word', async () => {
        await writeMany((list) => ({ ...list, points: list.points.filter(({ id }) => id !== 'cart-12') }));
        await desk.sync.flow.start(false);
        for (const viewport of [PHONE, WIDE]) {
          await inboxAt(viewport);
          await cdp.selectTab('Closed', '[data-inbox-queue]');
          await pressRow('long-1');
          await until(`Boolean(document.querySelector('[data-flow-ask="long-1"] [data-flow-stored] [data-flow-answered]'))`, 'what the server keeps');
          equal(await beside('[data-flow-ask="long-1"]'), [], `the kept card at ${viewport.width}px`);
          equal(await js(`[...document.querySelectorAll('[data-flow-ask] h2, [data-flow-ask] .flow-full')].map((one) => one.textContent)`), [TITLE, TITLE], 'with every letter of its title');
          if (viewport === PHONE) await cdp.click('[aria-label="Back to Needs you"]', 'the way back');
        }
        await bring();
      });

      await section('a second press after the last question of Flow does nothing to the card that opens', async () => {
        // The last one of the others, with one question that a press answers at once
        const next = desk.store.listCards('open').find(({ threadTitle }) => threadTitle === 'Docs Thread');
        const only = () => bring((list) => ({ ...list, products: list.products.map(({ asks: _, ...one }) => ({ ...one, parts: one.parts.map(({ asks: __, ...part }) => part) })), changes: [], points: list.points.map(({ ask, ...one }) => (one.id === 'pay-4' ? { ...one, ask } : one)) }));
        await only();
        const isNext = `document.querySelector('[data-card-detail]')?.dataset.cardId === ${q(next.id)}`;
        const button = '[data-decision-row] [data-choice-button="default"]';
        const out = () => browser.requests.filter(({ method, path }) => method !== 'GET' && path.includes(next.id)).length;
        const centre = (target) => js(`(() => { const { left, top, width, height } = document.querySelector(${q(target)}).getBoundingClientRect(); return [left + width / 2, top + height / 2]; })()`);
        /** Presses with the mouse, whatever is there. The page can be busy with the next card, and hears of it later. */
        const pressAt = ([x, y]) => Promise.all(['mousePressed', 'mouseReleased'].map((type) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })));
        for (const viewport of [WIDE, PHONE]) {
          await inboxAt(viewport);
          await cdp.click(`[data-queue-row][data-card-id="${next.id}"]`, 'the card above');
          await until(`${isNext} && Boolean(document.querySelector(${q(button)}))`, 'its answers');
          await sleep(500);
          const spot = await centre(button);
          if (viewport === PHONE) await cdp.click('[data-card-detail] [aria-label^="Back"]', 'the way back');
          for (const [first, second] of viewport === PHONE ? [['answer', 'press']] : [['answer', 'press'], ['answer', 'key'], ['Not now', 'press']]) {
            const how = `${first}, then a ${second} at ${viewport.width}px`;
            await openAsk('ask-16');
            const before = out();
            if (first === 'Not now') {
              await cdp.pointerClick('[data-flow-ask] [data-choice-button="hold"]', 'Not now');
              await until(`document.querySelectorAll('[data-not-now]').length > 1`, 'the days');
            }
            await sleep(800);
            const pressed = pressAt(await centre(first === 'answer' ? '[data-flow-answer="50"]' : '[data-not-now]'));
            await sleep(150);
            await Promise.all([pressed, second === 'press' ? pressAt(spot) : cdp.press('e')]);
            await until(isNext, `the card above opens after ${how}`);
            await sleep(500);
            equal([out() - before, desk.store.getCardById(next.id).status, await js(isNext)], [0, 'open', true], `nothing goes out of the card that opened: ${how}`);
            await cdp.clickText('Undo');
            await until(`${isOpen('ask-16')} && ${hasRow('ask-16')}`, 'Undo opens the question again');
            if (viewport === PHONE) await cdp.click('[aria-label="Back to Needs you"]', 'the way back');
          }
        }
        // The way back to the list sends nothing, so it is never too soon for it
        await openAsk('ask-16');
        await sleep(800);
        const back = await centre('[data-flow-ask] [aria-label="Back to Needs you"]');
        const answered = pressAt(await centre('[data-flow-answer="50"]'));
        await sleep(150);
        await Promise.all([answered, pressAt(back)]);
        await until(`!${hasRow('ask-16')} && !document.querySelector('[data-covers-phone]')`, 'Back leads to the list at once');
        await cdp.clickText('Undo');
        await until(`${isOpen('ask-16')} && ${hasRow('ask-16')}`, 'Undo opens the question again');
        // Once it has stood there for a moment it is a card as any other
        await inboxAt(WIDE);
        await openAsk('ask-16');
        await answer('50');
        await until(isNext, 'the card above opens');
        await sleep(900);
        await cdp.click(button, 'its answer');
        for (let i = 0; i < 100 && out() === 0; i += 1) await sleep(50);
        check(out() > 0, 'a press after a moment goes out');
        await bring();
      });

      await section('an answer of Flow waits for the newest list, and none goes out on one that is old', async () => {
        const waits = async () => js(`(() => {
          if (!window.realFetch) {
            window.realFetch = window.fetch;
            window.fetch = async (...request) => {
              if (/^\\/api\\/flow(\\?|$)/.test(String(request[0]))) {
                window.listAsked = true;
                if (window.listFails) throw new TypeError('Failed to fetch');
                await window.listHeld;
              }
              return window.realFetch(...request);
            };
          }
          window.listAsked = false;
          window.listHeld = new Promise((done) => { window.letListIn = done; });
          return true;
        })()`);
        const posts = () => browser.requests.filter(({ method, path }) => method === 'POST' && path === '/api/flow/answers').length;
        const change = (words) => (list) => ({
          ...list, made: new Date().toISOString(),
          points: list.points.map((one) => (one.id === 'find-5' ? { ...one, why: { ...one.why, text: words } } : one)),
          products: list.products.map((one) => ({ ...one, parts: one.parts.map((part) => (part.id === 'receipts' && words === 'New words.' ? { ...part, asks: part.asks.map((ask) => (ask.id === 'till-1' ? { ...ask, question: 'What does the counter print?' } : ask)) } : part)) })),
        });
        const choice = '[data-flow-answer="Say it"]';
        await bring();
        for (const [place, open] of [
          ['Needs you', async () => { await inboxAt(WIDE); await openAsk('till-1'); }],
          ['the page', async () => {
            await browser.navigate(`${desk.baseUrl}/?view=flow`);
            await until(`Boolean(document.querySelector('[data-flow-line="part:receipts"]'))`, 'the page');
            await cdp.click('[data-flow-line="part:receipts"] .flow-line-asks', 'its questions');
            await cdp.click('[data-flow-entry="ask:till-1"]', 'its row');
            await until(`Boolean(document.querySelector(${q(choice)}))`, 'its card');
          }],
        ]) {
          await bring();
          await open();
          await waits();
          let before = posts();
          await bring(change('One more try.'));
          await until('window.listAsked', 'the page hears of a newer list');
          await sleep(800);
          equal(await js(`[...document.querySelectorAll('[data-flow-answer]')].some((one) => one.disabled)`), false, `the buttons stay as they are in ${place}`);
          await cdp.click(choice, 'an answer on the list before');
          await until(`document.querySelector(${q(choice)})?.getAttribute('aria-busy') === 'true'`, 'the press waits');
          await sleep(300);
          equal(posts() - before, 0, 'and nothing has gone out');
          await js(`(window.letListIn(), true)`);
          for (let i = 0; i < 100 && posts() === before; i += 1) await sleep(50);
          equal(posts() - before, 1, `it goes out once the same question is there in ${place}`);
          await cdp.clickText('Undo');
          await until(`Boolean(document.querySelector(${q(choice)})) && !document.querySelector('[data-flow-answered]')`, 'Undo');

          await waits();
          before = posts();
          await bring(change('New words.'));
          await until('window.listAsked', 'the page hears of a newer list');
          await sleep(800);
          await cdp.click(choice, 'an answer to the words before');
          await until(`document.querySelector(${q(choice)})?.getAttribute('aria-busy') === 'true'`, 'the press waits');
          await js(`(window.letListIn(), true)`);
          await until(`document.querySelector('[data-flow-question]')?.innerText.includes('What does the counter print?')`, 'the card shows the new words');
          await waitText('Nothing was sent', 'and a notice says so');
          await sleep(300);
          equal(posts() - before, 0, `nothing goes out under other words in ${place}`);

          await js(`(window.listFails = true)`);
          await bring();
          await until(`document.querySelector('[data-flow-old]')?.innerText.includes('The newest list could not be read.')`, `the card says that it is old in ${place}`);
          equal(await js(`[...document.querySelectorAll('[data-flow-answer]')].every((one) => one.disabled)`), true, 'and holds its buttons');
          await js(`(window.listFails = false, true)`);
          await cdp.clickText('Try again', '[data-flow-old]');
          await until(`!document.querySelector('[data-flow-old]') && [...document.querySelectorAll('[data-flow-answer]')].every((one) => !one.disabled)`, 'until the list is here');
          equal(posts() - before, 0, 'and nothing went out');
        }
      });

      await section('Undo of an answer that was given in Later leads back to its question in Later', async () => {
        await bring();
        desk.store.updateCardStatus(cardOf('till-20').id, 'snoozed', { snoozedUntil: new Date(Date.now() + 3 * 86_400_000).toISOString() });
        desk.store.updateCardStatus(cardOf('till-21').id, 'snoozed', { snoozedUntil: new Date(Date.now() + 4 * 86_400_000).toISOString() });
        desk.sync.announce();
        await inboxAt(WIDE);
        await cdp.selectTab('Later', '[data-inbox-queue]');
        await openAsk('till-20');
        await answer('Say it');
        await until(`!${hasRow('till-20')}`, 'it leaves Later');
        await cdp.clickText('Undo');
        const back = `${isOpen('till-20')} && ${hasRow('till-20')} && Boolean(document.querySelector('[data-flow-put-off]')) && document.querySelector('[data-inbox-queue] [role="tab"][aria-selected="true"]')?.innerText.includes('Later')`;
        await until(back, 'Undo opens it again in Later');
        await sleep(1_500);
        check(await js(back), 'and it stays there');
        equal(cardOf('till-20').status, 'snoozed', 'as the server has it');
      });
    } finally {
      await second?.close();
      await browser.navigate('about:blank');
      await desk.stop();
      fs.rmSync(many, { recursive: true, force: true });
    }

    equal(requestsTo('/api/sync').length, 0, 'the run never asks the server to sync');
    equal(browser.pageErrors, [], 'no uncaught page errors');
    equal(browser.consoleErrors, [], 'no console errors');
    console.log(`E2E_UI_SMOKE_PASSED (${checks} checks in ${flows} flows)`);
  } catch (err) {
    const picture = process.env.E2E_FAILED_PICTURE;
    if (picture) await cdp.screenshot(picture).catch(() => {});
    if (browser.pageErrors.length) console.error('Page errors:', browser.pageErrors);
    if (browser.consoleErrors.length) console.error('Console errors:', browser.consoleErrors);
    throw err;
  } finally {
    await browser.close();
    await synthetic.stop();
  }
}

main().catch((err) => {
  console.error('E2E_UI_SMOKE_FAILED:', err);
  process.exit(1);
});
