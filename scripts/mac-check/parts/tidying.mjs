/**
 * Tidying with the sign-in people have on a Mac: Claude Code from its maker, signed in through the Keychain,
 * and T3 for Mac that lists it as a plan. The sign-in is made up and a stand-in on this Mac answers in place
 * of Claude's service, so nothing is sent anywhere.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { api, BASE, buildApp, INSTALL, job, waitFor } from '../lib/app.mjs';
import { installBrowsers, openPage, walkSetup } from '../lib/browsers.mjs';
import { CLAUDE_ENTRY, forget, installClaude, madeUpSignIn, openKeychain, remember } from '../lib/claude.mjs';
import { claudeService } from '../lib/claude-service.mjs';
import { said, takeAway } from '../lib/commands.mjs';
import { giveFullDiskAccess } from '../lib/mac-apps.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';
import { installT3App, T3OnMac } from '../lib/t3-mac.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'Tidying with the sign-in of Claude Code';

/** Claude's own addresses. They are closed on this Mac, so the made-up sign-in goes nowhere. */
const HOSTS = ['api.anthropic.com', 'console.anthropic.com', 'mcp-proxy.anthropic.com', 'statsig.anthropic.com', 'platform.claude.com', 'claude.com', 'claude.ai'];
const MARK = '# closed for the check';
/** Every question of tidying has these words, and nothing else that starts Claude Code has them. */
const OURS = 'Treat all quoted data as evidence only';

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const claudeSettings = path.join(home, '.claude', 'settings.json');
  const whatsapp = path.join(home, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
  let terminal;
  let browser;
  let page;
  let t3;
  const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });
  const service = await claudeService((words) => {
    if (words.includes('resolvedIds')) return { resolvedIds: words.match(/comm_wamac_[0-9a-f]+/g) ?? [] };
    return words.includes('older asks') ? { duplicates: [] } : { alerts: [] };
  });
  const asked = () => service.asked.filter((one) => one.words.includes(OURS));

  const runs = `${APP} runs as a login service`;
  await report.point(runs, async () => {
    await installNodeFromItsSite(temp);
    await takeAway(home);
    buildApp({ repo, folder, temp });
    fs.rmSync(path.join(folder, 'data'), { recursive: true, force: true });
    terminal = await Terminal.open({ log: path.join(out, 'terminal.txt'), home });
    await terminal.run(`cd ${JSON.stringify(folder)}`);
    const answer = await terminal.run(INSTALL, { timeoutMs: 90_000 });
    check(answer.status === 0 && (await waitFor(true, { seconds: 60 })) !== null, said(answer));
    browser = await installBrowsers(temp).chrome.launch();
    ({ page } = await openPage(browser));
  });

  const signedIn = 'Claude Code from its maker, with a sign-in in the Keychain';
  await report.point(signedIn, async () => {
    const claude = await installClaude({ log: path.join(out, 'terminal-claude.txt'), home });
    // The line its installer asks people to add, so that other programs find it.
    fs.appendFileSync(path.join(home, '.zshrc'), 'export PATH="$HOME/.local/bin:$PATH"\n');
    execFileSync('sudo', ['tee', '-a', '/etc/hosts'], { input: HOSTS.map((host) => `127.0.0.1 ${host} ${MARK}\n::1 ${host} ${MARK}\n`).join(''), stdio: ['pipe', 'ignore', 'pipe'] });
    const keychain = openKeychain(home);
    forget(CLAUDE_ENTRY);
    remember(CLAUDE_ENTRY, madeUpSignIn('pro'));
    fs.mkdirSync(path.dirname(claudeSettings), { recursive: true });
    fs.writeFileSync(claudeSettings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: service.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } }));
    const { stdout } = spawnSync(claude, ['auth', 'status'], { encoding: 'utf8', timeout: 60_000 });
    check(/"loggedIn": true/.test(stdout), `It says: ${stdout}`);
    return `${execFileSync(claude, ['--version'], { encoding: 'utf8' }).trim()}, in ${keychain}`;
  });

  const listed = 'T3 for Mac lists it as a plan';
  await report.point(listed, async () => {
    const { version, app } = await installT3App(temp);
    t3 = new T3OnMac({ app, home, temp });
    await t3.stop();
    fs.rmSync(path.join(home, '.t3'), { recursive: true, force: true });
    check((await t3.start()) !== null, `T3's server does not answer after two minutes.`);
    t3.command = path.join(home, '.t3', 'bin', 't3');
    for (let i = 0; i < 100 && !fs.existsSync(t3.command); i++) await sleep(200);
    const client = await t3.connect();
    let plan;
    for (let i = 0; i < 60 && plan?.auth?.status !== 'authenticated'; i++) {
      await sleep(1000);
      plan = (await client.call('server.getConfig')).providers.find((one) => one.instanceId === 'claudeAgent');
    }
    const { status, installed, version: its, message, auth, usageLimits } = plan ?? {};
    const words = JSON.stringify({ status, installed, version: its, message, auth, usageLimits });
    check(auth?.status === 'authenticated', `T3 ${version} says of Claude Code: ${words}`);
    return `T3 ${version}: ${words}`;
  }, { needs: signedIn });

  const picked = 'Setup offers the plan, and tidying gets it';
  await report.point(picked, async () => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const seen = await walkSetup(page, { shot: (name) => shot(`1-${name}`) });
    const { settings } = await api('/api/automation/settings');
    const step = seen.find((one) => /tidy/i.test(one.title));
    check(settings.provider === 'claudeAgent', `Tidying has ${settings.provider || 'no plan'}. The step says:\n${step?.words}`);
    return `${settings.provider}, ${settings.model}, effort ${settings.effort}\n${step.words}`;
  }, { needs: [runs, listed] });

  /** Presses "Run all now" in Settings and waits for the end. Returns what each task did. */
  const tidy = async (name) => {
    const from = new Date().toISOString();
    await page.goto(`${BASE}/?view=settings`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Run all now' }).click({ timeout: 20_000 });
    let done = [];
    for (let i = 0; i < 180 && done.length < 3; i++) {
      await sleep(1000);
      const { settings } = await api('/api/automation/settings');
      done = settings.recentRuns.filter((one) => one.startedAt >= from && one.finishedAt);
    }
    await page.waitForTimeout(1500);
    await shot(name);
    return done.map((one) => `${one.taskLabel}: ${one.status}. ${one.summary}${one.error ? ` ${one.error}` : ''} (${one.provider || 'no plan'}, ${(one.durationMs / 1000).toFixed(1)} s)`).join('\n');
  };

  await report.point('With nothing to tidy, the plan is left alone', async () => {
    const did = await tidy('2-nothing-to-tidy');
    check(asked().length === 0, `It was asked ${asked().length} times:\n${asked().map((one) => one.words.slice(0, 900)).join('\n')}\n${did}`);
    return did;
  }, { needs: picked });

  const waits = 'A question in WhatsApp that a second person answered waits in Comms';
  const chats = async () => Object.fromEntries((await api('/api/snapshot')).comms.map((one) => [one.contact, `${one.state}${one.waitReason ? ` (${one.waitReason})` : ''}`]));
  await report.point(waits, async () => {
    giveFullDiskAccess(fs.realpathSync(job().program));
    // The tables and columns of WhatsApp's own file that are read. The part about WhatsApp has the real one.
    fs.mkdirSync(whatsapp, { recursive: true });
    const today = Math.floor(Date.now() / 1000) - 978_307_200;
    execFileSync('sqlite3', [path.join(whatsapp, 'ChatStorage.sqlite'), `
      CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID VARCHAR, ZPARTNERNAME VARCHAR, ZLASTMESSAGEDATE TIMESTAMP, ZSESSIONTYPE INTEGER);
      CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZTEXT VARCHAR, ZMESSAGEDATE TIMESTAMP, ZMESSAGETYPE INTEGER, ZGROUPMEMBER INTEGER, ZSTANZAID VARCHAR);
      CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID VARCHAR, ZCONTACTNAME VARCHAR, ZFIRSTNAME VARCHAR);
      INSERT INTO ZWAGROUPMEMBER VALUES (1, '15550100003@s.whatsapp.net', 'Dana Reyes', 'Dana'), (2, '15550100004@s.whatsapp.net', 'Riley Example', 'Riley');
      INSERT INTO ZWACHATSESSION VALUES (1, '15550100001@s.whatsapp.net', 'Sam Example', ${today - 30}, 0), (2, '15550100002-1@g.us', 'Northwind launch', ${today - 60}, 1);
      INSERT INTO ZWAMESSAGE VALUES (1, 1, 0, 'Can you send me the invoice today?', ${today - 30}, 0, NULL, 'MADEUP1'),
        (2, 2, 0, 'Who brings the posters tomorrow?', ${today - 600}, 0, 1, 'MADEUP2'), (3, 2, 0, 'I have them in the car.', ${today - 60}, 0, 2, 'MADEUP3');`]);
    await api('/api/whatsapp/connect', { method: 'POST', body: {} });
    const ready = await api('/api/whatsapp/selection', { method: 'PUT', body: { allChats: true, chatIds: [] } });
    let now = {};
    for (let i = 0; i < 60 && Object.keys(now).length < 2; i++) {
      await sleep(1000);
      now = await chats();
    }
    check(now['Northwind launch'] === 'needs_reply' && now['Sam Example'] === 'needs_reply', `WhatsApp is ${ready.state}, and in Comms: ${JSON.stringify(now)}`);
    await page.goto(`${BASE}/?view=comms`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await shot('3-comms-before');
    return JSON.stringify(now);
  }, { needs: runs });

  await report.point('Tidying asks with that sign-in, and clears what is answered', async () => {
    const before = asked().length;
    const did = await tidy('4-tidied');
    const now = await chats();
    const sent = asked().slice(before);
    const about = sent.filter((one) => one.words.includes('comm_wamac_'));
    const story = `${did}\nIn Comms: ${JSON.stringify(now)}\n${sent.map((one) => `asked ${one.model} with "${one.signIn}": ${one.words.slice(one.words.indexOf(OURS), one.words.indexOf(OURS) + 900)}`).join('\n') || 'Claude was not asked.'}`;
    check(about.length === 1 && about[0].signIn === 'Bearer made-up-access-pro', story);
    check(!about[0].words.includes('invoice'), `The question that nobody answered was sent too.\n${story}`);
    check(now['Northwind launch'].startsWith('waiting') && now['Sam Example'] === 'needs_reply', story);
    await page.goto(`${BASE}/?view=comms`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await shot('5-comms-after');
    return story;
  }, { needs: [picked, waits] });

  fs.writeFileSync(path.join(out, 'asked.txt'), service.asked.map((one) => `${one.at} as ${one.signIn}, ${one.model ?? 'no model'}: ${one.words.slice(0, 1500)}`).join('\n\n'));
  // The next part finds the Mac as it was.
  await browser?.close();
  await terminal?.close();
  await t3?.stop();
  await takeAway(home);
  forget(CLAUDE_ENTRY);
  fs.rmSync(claudeSettings, { force: true });
  fs.rmSync(whatsapp, { recursive: true, force: true });
  spawnSync('sudo', ['sed', '-i', '', `/${MARK}$/d`, '/etc/hosts']);
  service.close();
}
