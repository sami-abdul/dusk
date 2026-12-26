/**
 * Tidying with the sign-in people have on a Mac: Claude Code from its maker, signed in through the Keychain,
 * and T3 for Mac that lists it as a plan. The sign-in is made up and a stand-in on this Mac answers in place
 * of Claude's service, so nothing is sent anywhere.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { api, BASE, buildApp, INSTALL, waitFor } from '../lib/app.mjs';
import { installBrowsers, openPage, walkSetup } from '../lib/browsers.mjs';
import { CLAUDE_ENTRY, forget, installClaude, madeUpSignIn, openKeychain, remember } from '../lib/claude.mjs';
import { claudeService } from '../lib/claude-service.mjs';
import { said, takeAway } from '../lib/commands.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';
import { openT3 } from '../lib/t3-mac.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';
import { ANSWERED, OPEN, whatsappFolder, writeChats } from '../lib/whatsapp-file.mjs';

export const title = 'Tidying with the sign-in of Claude Code';

/** Claude's own addresses. They are closed on this Mac, so the made-up sign-in goes nowhere. */
const HOSTS = ['api.anthropic.com', 'console.anthropic.com', 'mcp-proxy.anthropic.com', 'statsig.anthropic.com', 'platform.claude.com', 'claude.com', 'claude.ai'];
const MARK = '# closed for the check';
const TURNS = 'others still wait for a reply from them';

/** The plan gets one JSON line per conversation, with a fresh ID even when it checks a chat again on its own. */
export function readChats(words) {
  const { content } = JSON.parse(words)[0];
  const prompt = typeof content === 'string' ? content : content.map((block) => block.text).join('\n');
  const chats = prompt.split('\n').filter((line) => line.startsWith('{"id":')).map((line) => {
    const { id, messages } = JSON.parse(line);
    const answered = messages.some(({ text }) => text.includes(ANSWERED.question)) &&
      messages.some(({ text }) => text.includes(ANSWERED.answer.replace('@You ', '')));
    return { id, waits: answered ? 'no' : 'yes', since: answered ? 0 : 1, youAuthors: [],
      wants: answered ? '' : 'Sam asks for the invoice.', why: answered ? 'Riley has the posters.' : '' };
  });
  return { chats };
}

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const claudeSettings = path.join(home, '.claude', 'settings.json');
  let terminal;
  let browser;
  let page;
  let t3;
  const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });
  const service = await claudeService((words) => {
    if (words.includes(TURNS)) return readChats(words);
    if (words.includes('waitingOnYou')) return { summary: 'They ask about the opening hours.', waitingOnYou: [], waitingOnThem: [], needNothing: [] };
    return words.includes('older asks') ? { duplicates: [] } : { alerts: [] };
  });
  const asked = () => service.asked.filter(({ words }) => words.includes(TURNS) || words.includes('Treat all quoted data as evidence only'));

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
    let version;
    ({ t3, version } = await openT3({ home, temp }));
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

  const picked = 'Setup offers the plan, and tidying gets it';
  await report.point(picked, async () => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const seen = await walkSetup(page, { shot: (name) => shot(`1-${name}`) });
    const { settings } = await api('/api/automation/settings');
    const step = seen.find((one) => /tidy/i.test(one.title));
    check(settings.provider === 'claudeAgent', `Tidying has ${settings.provider || 'no plan'}. The step says:\n${step?.words}`);
    return `${settings.provider}, ${settings.model}, effort ${settings.effort}\n${step.words}`;
  }, { needs: [runs, listed] });

  /** Presses the button in Settings that starts all of them, and waits until every task has done its work. Returns what each did. */
  const tidy = async (name) => {
    const from = new Date().toISOString();
    const wanted = (await api('/api/automation/settings')).settings.tasks.filter((one) => one.enabled).map((one) => one.label);
    await page.goto(`${BASE}/?view=settings`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-run-all-automation]').click({ timeout: 20_000 });
    let done = [];
    for (let i = 0; i < 240 && done.length < wanted.length; i++) {
      await sleep(1000);
      const { settings } = await api('/api/automation/settings');
      done = settings.recentRuns.filter((one) => one.startedAt >= from && one.finishedAt);
    }
    await page.waitForTimeout(1500);
    await shot(name);
    const did = done.map((one) => `${one.taskLabel}: ${one.status}. ${one.summary}${one.error ? ` ${one.error}` : ''} (${one.provider || 'no plan'}, ${(one.durationMs / 1000).toFixed(1)} s)`).join('\n');
    check(wanted.length > 0 && done.length === wanted.length && done.every((one) => one.status === 'ok'), `It should have done these: ${wanted.join(', ')}. It did:\n${did || 'nothing'}`);
    return did;
  };

  await report.point('With nothing to tidy, the plan is left alone', async () => {
    const did = await tidy('2-nothing-to-tidy');
    check(asked().length === 0, `It was asked ${asked().length} times:\n${asked().map((one) => one.words.slice(0, 900)).join('\n')}\n${did}`);
    return did;
  }, { needs: picked });

  const waits = 'Comms receives an open question and a question someone else answered in WhatsApp';
  const cleared = 'waiting (resolved_by_reconciler)';
  const chats = async () => Object.fromEntries((await api('/api/snapshot')).comms.map((one) => [one.contact, `${one.state}${one.waitReason ? ` (${one.waitReason})` : ''}`]));
  await report.point(waits, async () => {
    writeChats(home);
    await api('/api/whatsapp/connect', { method: 'POST', body: {} });
    const ready = await api('/api/whatsapp/selection', { method: 'PUT', body: { allChats: true, chatIds: [] } });
    let now = {};
    for (let i = 0; i < 60 && Object.keys(now).length < 2; i++) {
      await sleep(1000);
      now = await chats();
    }
    check(['needs_reply', cleared].includes(now[ANSWERED.chat]) && now[OPEN.chat] === 'needs_reply', `WhatsApp is ${ready.state}, and in Comms: ${JSON.stringify(now)}`);
    await page.goto(`${BASE}/?view=comms`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await shot('3-comms-before');
    return JSON.stringify(now);
  }, { needs: runs });

  await report.point('Tidying asks with that sign-in, and clears what is answered', async () => {
    // Dusk can ask as soon as the messages arrive, before the person presses Tidy now.
    const did = await tidy('4-tidied');
    let now = await chats();
    for (let i = 0; i < 45 && now[ANSWERED.chat] !== cleared; i++) {
      await sleep(1000);
      now = await chats();
    }
    const sent = asked().filter(({ words }) => words.includes(TURNS));
    const story = `${did}\nIn Comms: ${JSON.stringify(now)}\n${sent.map((one) => `asked ${one.model} with "${one.signIn}": ${one.words.slice(-900)}`).join('\n') || 'Claude was not asked.'}`;
    check(sent.some(({ words }) => words.includes(ANSWERED.question)) && sent.every(({ signIn }) => signIn === 'Bearer made-up-access-pro'), story);
    check(now[ANSWERED.chat] === cleared && now[OPEN.chat] === 'needs_reply', story);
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
  fs.rmSync(whatsappFolder(home), { recursive: true, force: true });
  spawnSync('sudo', ['sed', '-i', '', `/${MARK}$/d`, '/etc/hosts']);
  service.close();
}
