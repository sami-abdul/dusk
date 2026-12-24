// A tablet is turned while a notice of a new card stands, and while the line about a missed sound stands.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.cwd();
const out = process.env.OUT;
const load = (file) => import(pathToFileURL(path.join(repo, file)).href);
const { SyncEngine } = await load('server/dist/sync.js');
let sync;
const { announce } = SyncEngine.prototype;
SyncEngine.prototype.announce = function (...all) { sync = this; return announce.apply(this, all); };
const { bootSyntheticApp, FIXTURE, openBrowser, sleep } = await load('scripts/lib/synthetic-app.mjs');

const app = await bootSyntheticApp();
const browser = await openBrowser(['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=document-user-activation-required']);
const { cdp } = browser;
const problems = [];
const say = (...words) => console.log(new Date().toISOString().slice(11, 23), ...words);
const LYING = { width: 1133, height: 744, scale: 1 };
const STANDING = { width: 744, height: 1133, scale: 1 };

let filed = 0;
async function file(title) {
  const id = `card-new-${++filed}`;
  app.store.upsertCard({
    id, fingerprint: id, kind: 'decision', status: 'open', priority: 'high', basePriority: 'high', title, summary: title, body: `${title}\n\nA4 fits the printer, A5 fits the envelope.`,
    workspace: FIXTURE.workspaces[0].id, score: 90, threadId: null, askMessageId: null, askCreatedAt: new Date().toISOString(), metadata: {},
    recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: [], threadTitle: 'Print shop', threadLink: null, sourceRef: null,
    sender: null, channel: null, buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  });
  await sync.syncNow(true);
  return id;
}
const notice = () => cdp.evalJs(`[...document.querySelectorAll('[data-glass-toast]')].map((toast) => { const r = toast.getBoundingClientRect(); return { text: toast.innerText.replace(/\\s+/g, ' '), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width) }; })`);
async function stands(name, words) {
  await cdp.waitFor(`[...document.querySelectorAll('[data-glass-toast]')].some((toast) => ${words}.test(toast.innerText))`, `${words} in ${name}`, 9000)
    .catch((err) => problems.push(`${name}: ${String(err).slice(0, 300)}`));
  await sleep(1200);
  const all = await notice();
  say(name, JSON.stringify(all));
  if (all.length !== 1) problems.push(`${name}: ${all.length} notices`);
  await cdp.screenshot(path.join(out, `${name}.png`));
}

try {
  for (const [kind, choice] of [['card', 'notices'], ['sound', 'sound']]) {
    await cdp.setViewport(LYING);
    await browser.navigate(app.baseUrl);
    await cdp.evalJs(`localStorage.setItem('command-inbox-alert-choice', ${JSON.stringify(choice)})`);
    await browser.navigate(`${app.baseUrl}/?view=health`);
    await cdp.waitFor(`document.body.innerText.length > 200`, kind);
    await sleep(1500);
    const id = await file('Choose the paper size');
    const words = kind === 'card' ? '/Choose the paper size/' : '/could not ring/';
    if (kind === 'sound') {
      // Once its card is dealt with, the page says that it could not ring.
      await stands('sound-0-card', '/Choose the paper size/');
      app.store.updateCardStatus(id, 'done');
      await sync.syncNow(true);
    }
    await stands(`${kind}-1-lying`, words);
    await cdp.setViewport(STANDING);
    await stands(`${kind}-2-standing`, words);
    await cdp.setViewport(LYING);
    await stands(`${kind}-3-lying`, words);
    app.store.updateCardStatus(id, 'done');
    await sync.syncNow(true);
  }
} catch (err) {
  problems.push(String(err?.stack ?? err));
} finally {
  say('page errors', JSON.stringify(browser.pageErrors), 'console', JSON.stringify(browser.consoleErrors.slice(0, 10)));
  for (const problem of problems) say('PROBLEM', problem);
  await browser.close();
  await app.stop();
}
process.exit(problems.length ? 1 : 0);
