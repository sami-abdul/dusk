#!/usr/bin/env node
/**
 * Takes the picture in the README: the inbox with made-up people and projects, at mid-morning.
 *
 *   node scripts/readme-picture.mjs [file.webp]
 *
 * Needs a build (`pnpm build`) and a local Chrome. Without a name it replaces docs/inbox.webp.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootSyntheticApp, FIXTURE, openBrowser, REPO_ROOT, sleep } from './lib/synthetic-app.mjs';

const file = path.resolve(process.argv[2] ?? path.join(REPO_ROOT, 'docs', 'inbox.webp'));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const now = Date.now();
const ago = (ms) => new Date(now - ms).toISOString();
const link = (id) => ({ threadId: id, threadLink: `t3-thread://v2/env-e2e/${id}` });

const DATABASE = [
  'The rehearsal worked, and no order was lost.',
  '',
  '| Step | Time | Result |',
  '| --- | ---: | --- |',
  '| Copy the orders | 11m 40s | Passed |',
  '| Switch over | 2m 05s | Passed |',
  '| Compare the totals | 3m 12s | Passed |',
  '',
  'NEEDS YOU',
  'Needs operator:',
  '1. Move the shop to the new database tonight?',
  '2. Which words for the notice on the shop?',
  '3. Keep the old database?',
  'Default:',
  '1. Start at 22:00, after the last orders',
  '2. Show "Back at 22:30"',
  '3. Keep it for 7 days, then ask again',
].join('\n');

/** What waits: the thread it is from, how much it presses, what it asks, and since when. */
const CARDS = [
  { thread: 'Shop database', priority: 'high', kind: 'decision', asked: 18 * MINUTE, due: 7 * HOUR, body: DATABASE,
    items: [
      { ask: 'Move the shop to the new database tonight?', answer: 'Start at 22:00, after the last orders',
        context: 'It takes about 17 minutes. The shop is closed for the last five.', due: 7 * HOUR },
      { ask: 'Which words for the notice on the shop?', answer: 'Show "Back at 22:30"', safe: true },
      { ask: 'Keep the old database?', answer: 'Keep it for 7 days, then ask again', safe: true },
    ] },
  { thread: 'Customer mail', priority: 'high', kind: 'outbound_draft', asked: 42 * MINUTE, due: 30 * HOUR,
    items: [{ ask: 'Send the reply to Dana Reyes about the invoice' }],
    metadata: { draftBody: 'Hello Dana, the corrected invoice is attached.', draftContact: 'Dana Reyes', draftChannel: 'Email' } },
  { thread: 'App release', priority: 'normal', kind: 'decision', asked: HOUR, items: [{ ask: 'Publish version 2.4 of the app?', answer: 'Publish it on Monday' }] },
  { thread: 'Nightly tests', priority: 'normal', kind: 'decision', asked: 3 * HOUR, items: [{ ask: 'Sign in to the package registry again' }] },
  { thread: 'Trip to Lisbon', workspace: 'ws-beta', priority: 'low', kind: 'decision', asked: 5 * HOUR,
    items: [{ ask: 'Take the 09:12 train or the one at noon?', answer: 'Hold two seats at 09:12', safe: true }] },
];

const id = (thread) => `thread-${thread.toLowerCase().replaceAll(' ', '-')}`;
const due = (ms) => (ms ? new Date(now + ms).toISOString() : null);

function card({ thread, workspace = 'ws-alpha', priority, kind, asked, items, body, metadata = {}, ...rest }, place) {
  return {
    fingerprint: `picture_${place}`, kind, workspace, priority, basePriority: priority, score: 100 - place, status: 'open',
    title: `${thread}: ${items[0].ask}`, summary: items[0].ask, body: body ?? items[0].ask,
    recommendedDefault: items[0].answer ?? null, reversibleDefault: Boolean(items[0].safe), defaultDeadlinePkt: null, dueAt: due(rest.due),
    ...link(id(thread)), threadTitle: thread, sender: thread, sourceRef: `t3:${id(thread)}`, channel: 'T3 Thread',
    askMessageId: `${id(thread)}-ask`, askCreatedAt: ago(asked), buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
    items: items.map((item, at) => ({
      itemNumber: at + 1, ask: item.ask, context: item.context, defaultAction: item.answer ?? '', hasDefault: Boolean(item.answer),
      reversible: Boolean(item.safe), deadlinePkt: null, deadlineAt: due(item.due),
    })),
    metadata,
  };
}

/** The conversation of the open card, as T3 would answer. */
const said = (who, before, text, name = `${before}`) =>
  ({ message_id: name, role: who === 'agent' ? 'assistant' : 'user', created_by: who, created_at: ago(before), text });
const conversation = [
  said('user', 26 * HOUR, 'Move the shop to the new database. Ask me before you touch the live one.'),
  said('agent', 26 * HOUR - 2 * MINUTE, 'I will rehearse it on a copy first and come back to you.'),
  said('agent', CARDS[0].asked, DATABASE, `${id(CARDS[0].thread)}-ask`),
];

Object.assign(FIXTURE.workspaces[0], { label: 'Work' });
Object.assign(FIXTURE.workspaces[1], { label: 'Personal' });
// A newcomer has T3's app. On Linux it leaves this file, and the open card then has the button that opens its thread there.
const share = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-picture-'));
fs.mkdirSync(path.join(share, 'applications'));
fs.writeFileSync(path.join(share, 'applications', 'com.t3tools.T3Code.desktop'), `Exec="${process.execPath}" %U\n`);
process.env.XDG_DATA_HOME = share;
const { store, tmpRoot, baseUrl, stop } = await bootSyntheticApp();
// A newcomer's agents know no lanes, so the reply field offers none.
fs.rmSync(path.join(tmpRoot, 'wattson'), { recursive: true });
const browser = await openBrowser();
try {
  store.db.exec('DELETE FROM cards');
  CARDS.map(card).forEach((one) => store.upsertCard(one));
  store.replaceWorkstreams(CARDS.map(({ thread, workspace = 'ws-alpha', asked }) => ({
    ...link(id(thread)), id: `ws_${id(thread)}`, workspace, title: thread, status: 'needs_you',
    activeProvider: 'claude', activeModel: 'claude-opus-5-5', activeOptions: { effort: 'high' }, lane: 'unknown',
    blockedOnMeCount: 1, waitingOnOthersCount: 0, runningWorkersCount: 0, itemCount: 3, compactionRisk: false,
    openPrs: [], blockedOnMeSummary: [], waitingOnOthersSummary: [], runningSummary: [], lastActivityAt: ago(asked),
  })));
  store.replaceSubscriptions([{
    id: 'sub_claude', name: 'Claude', provider: 'claude', providerId: 'claude', state: 'can_serve', canServe: true, fiveHourPct: 15, sevenDayPct: 24,
    fiveHourResetsAt: null, sevenDayResetsAt: null, runs24h: 6, failedRuns24h: 0, routingOrder: 1, isLastResort: false, updatedAt: ago(0),
  }]);
  fs.writeFileSync(path.join(tmpRoot, 'bin', 'threads.json'), JSON.stringify({ [id(CARDS[0].thread)]: conversation }));

  const { cdp } = browser;
  // Half past ten or so wherever it is taken. These zones count the other way round.
  const east = ((10 - new Date(now).getUTCHours() + 36) % 24) - 12;
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east)}` });
  await cdp.setViewport({ width: 1200, height: 800, scale: 2 });
  await browser.navigate(baseUrl);
  await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${CARDS.length}`, 'the cards');
  await cdp.evalJs(`[...document.querySelectorAll('[data-queue-row]')].find((row) => row.textContent.includes('Shop database')).click()`);
  await cdp.waitFor(`document.querySelectorAll('[data-chat-row]').length >= ${conversation.length}`, 'the conversation');
  await cdp.evalJs('document.fonts.ready.then(() => true)');
  await sleep(1500);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: 80 });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${file}, ${Math.round(fs.statSync(file).size / 1000)} KB`);
} finally {
  await browser.close();
  await stop();
  fs.rmSync(share, { recursive: true });
}
