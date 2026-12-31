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
      console.log(`FAILED  ${name} ${String(err).slice(0,1500).split('Page text')[0]}`); await cdp.screenshot(`${process.env.OUT}/f${flows}.png`).catch(()=>{}); flows += 1; return;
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
    const { flowShop } = await import('../packages/shared/src/__tests__/fixtures/flow-shop.ts');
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
          for (const first of ['answer', 'Not now']) for (const second of ['press', 'key']) {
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
