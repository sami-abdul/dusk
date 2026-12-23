/**
 * What someone does who has T3 on a Mac and gets an archive of the code: unpack it, install it with one
 * command, set it up, update it with a newer archive, go back, and meet a version that does not start.
 * Then move it, start over, remove it and come back. Last, the update for those who installed it before
 * there was an update command. The lines typed here are the README's, so one that does not work fails here.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { api, BASE, job, listener, waitFor } from '../lib/app.mjs';
import { answerCard, installBrowsers, openPage, realFaults, walkSetup } from '../lib/browsers.mjs';
import { agree, build, said, takeAway, watchSilence } from '../lib/commands.mjs';
import { cardOf, holds, machine, machineIs, thisMac } from '../lib/inbox.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { readme } from '../lib/readme.mjs';
import { check } from '../lib/report.mjs';
import { installT3App, T3OnMac } from '../lib/t3-mac.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'A newcomer installs, sets up, updates, goes back and leaves';

const INSTALL = 'sh scripts/install.sh';
const RUNS = /runs at http:\/\/127\.0\.0\.1:8470/;
const ASKING = ['one-ask', 'approval', 'failed-run'];

export default async function run(report, { repo, out, home, temp }) {
  const text = readme(path.join(repo, 'README.md'));
  const downloads = path.join(home, 'Downloads');
  const archive = path.join(downloads, 'dusk.tar.gz');
  const source = path.join(temp, 'versions-to-hand-out');
  const git = (...args) => execFileSync('git', ['-C', source, '-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  /** A command that stands in the middle of the README's text. */
  const lineIn = (section, pattern) => {
    const line = pattern.exec(text.all.find((one) => one.title === section)?.text ?? '')?.[1];
    check(line, `The README's section "${section}" no longer names that command.`);
    return line;
  };

  let terminal;
  let windows = 0;
  const openWindow = async (name) => {
    await terminal?.close();
    windows += 1;
    terminal = await Terminal.open({ log: path.join(out, `terminal-${windows}-${name}.txt`), home });
  };
  /** Types a command that has to work, and gives what it said. */
  const type = async (command) => {
    const answer = await terminal.run(command, { timeoutMs: 10 * 60_000 });
    check(answer.status === 0, `$ ${command}\n${answer.output.split('\n').slice(-30).join('\n')}\nended with ${answer.status}`);
    return answer.output;
  };
  /** Days later: a new window, which knows nothing of what was typed in the last one. */
  const comeBack = async (name, folder) => {
    await openWindow(name);
    if (folder) await type(`cd ${JSON.stringify(folder)}`);
  };

  // ---- What is there before the first line is typed ----

  await takeAway(home);
  fs.rmSync(path.join(home, 'dusk'), { recursive: true, force: true });
  fs.mkdirSync(downloads, { recursive: true });

  const node = 'Node.js from the installer on its site';
  await report.point(node, () => installNodeFromItsSite(temp));
  const versions = 'The archives: this version, a newer one, and one that does not start';
  const files = {};
  let before;
  await report.point(versions, () => {
    // The job fetched one commit, and the copies from before the update command need an older one.
    const at = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    const head = at('rev-parse', 'HEAD');
    if (at('rev-parse', '--is-shallow-repository') === 'true') at('fetch', '--quiet', '--unshallow', '--no-tags', 'origin', head);
    execFileSync('git', ['clone', '--quiet', repo, source], { stdio: 'pipe' });
    before = git('rev-parse', `${git('log', '--diff-filter=A', '--format=%H', '--', 'scripts/update.sh').split('\n').at(-1)}^`);
    const pack = (name, commit = 'HEAD') => git('archive', '--format=tar.gz', '-o', (files[name] = path.join(temp, `${name}.tar.gz`)), commit);
    const change = (name, file, how) => {
      const now = fs.readFileSync(path.join(source, file), 'utf8');
      const next = how(now);
      check(next !== now, `${file} is not as it was, so this makes no ${name} version any more.`);
      fs.writeFileSync(path.join(source, file), next);
      git('commit', '--quiet', '--all', '--message', `A ${name} version`);
      pack(name);
    };
    pack('old', before);
    pack('this');
    git('branch', 'handed-out');
    change('newer', 'README.md', (now) => `${now}\nA newer version.\n`);
    // It opens a copy of the inbox without a fault, and ends with an error when it is started.
    change('broken', 'server/src/index.ts', (now) => now.replace(/^export async function startServer\(.*\{$/m, "$&\n  if (process.pid) throw new Error('This version is broken on purpose.');"));
    return `This version is ${head.slice(0, 7)}, the last one without the update command ${before.slice(0, 7)}.`;
  });

  let t3;
  let threads = {};
  const t3Open = 'T3 for Mac is open, with threads that ask for something';
  await report.point(t3Open, async () => {
    const { version, app } = await installT3App(temp);
    t3 = new T3OnMac({ app, home, temp });
    check((await t3.start()) !== null, `T3's server does not answer after two minutes.`);
    t3.command = path.join(home, '.t3', 'bin', 't3');
    for (let i = 0; i < 100 && !fs.existsSync(t3.command); i++) await sleep(200);
    await t3.addAgent('/usr/local/bin/node');
    threads = await t3.content('one-ask', 'done', 'approval', 'failed-run');
    return `${version}, with ${Object.keys(threads).join(', ')}`;
  }, { needs: node });

  let browser;
  let page;
  let faults;
  const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });
  await report.point('Chrome is there', async () => {
    browser = await installBrowsers(temp).chrome.launch();
    ({ page, faults } = await openPage(browser));
  });

  // ---- What it looks at, for every kind of copy ----

  /** Goes through setup on the page, then changes what an update could lose. */
  const setUp = async (name) => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const seen = await walkSetup(page, { shot: (step) => shot(`${name}-${step}`) });
    await machineIs(thisMac, 'online', 60);
    for (const key of ASKING) check(await cardOf(threads[key]), `The thread "${key}" has no card.`);
    const { state } = await api('/api/onboarding/state');
    await api('/api/onboarding/complete', { method: 'POST', body: { expectedVersion: state.version, preferences: { quietHours: { enabled: true, start: '22:30', end: '06:45' } } } });
    const { contexts } = await api('/api/settings/contexts');
    await api('/api/settings/contexts', { method: 'PATCH', body: { contextId: contexts.find((one) => one.label === 'Personal').contextId, hidden: true } });
    await addRule('from before');
    await opens(`${name}-set-up`);
    return seen.map((step) => `${step.step}. ${step.title}: "${step.button}"`).join('\n');
  };
  const addRule = (matchValue) => api('/api/rules', { method: 'POST', body: { ruleType: 'boost', matchField: 'keyword', matchValue, reason: 'It must survive.' } });
  /** What a person has in it: the pairing, what waits, and what they chose. */
  const holding = async () => {
    await machineIs(thisMac, 'online', 90);
    // Time for the first look at T3 to add or take away what it should not.
    await sleep(5000);
    const { rules, contextVisibility } = await api('/api/snapshot');
    const { state } = await api('/api/onboarding/state');
    const { start, end } = state.committedPreferences.quietHours;
    return [
      `this Mac is ${(await machine(thisMac)).id}`,
      `cards for ${(await holds(threads)).carded.join(', ')}`,
      `rules: ${rules.map((rule) => rule.matchValue).sort().join(', ')}`,
      `hidden workspaces: ${contextVisibility.hiddenContextIds.join(', ')}`,
      `quiet from ${start} to ${end}`,
      `setup ${state.status}`,
    ].join('\n');
  };
  const holdsStill = async (wanted, answer) => {
    const now = await holding();
    check(now === wanted, `It held:\n${wanted}\nNow it holds:\n${now}\n${said(answer)}`);
  };
  /** Opens the page anew: it has to be the inbox, with cards in it, and not setup. */
  const opens = async (name) => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await shot(name);
    check((await page.locator('[data-onboarding]').count()) === 0, 'The page starts setup again.');
    check((await page.locator('[data-card-id]').count()) > 0, 'The page shows no card.');
  };
  const runsHere = (place) => {
    const now = job();
    const { pid } = JSON.parse(fs.readFileSync(path.join(place, 'data', 'running.json'), 'utf8'));
    check(now?.pid && now.pid === listener() && now.pid === pid, `launchd does not run this copy: ${JSON.stringify(now)}, and its folder names process ${pid}.`);
    return `launchd runs it, with the inbox in ${place.replace(home, '~')}/data`;
  };

  // ---- The newcomer ----

  const folder = path.join(home, 'dusk');
  const update = () => lineIn(`Update ${APP}`, /`(sh scripts\/update\.sh ~[^`]+)`/);
  const back = () => text.commandsOf(`Update ${APP}`).flat().find((command) => command.includes('--back'));

  const unpacked = 'Unpack the archive as the README says';
  await report.point(unpacked, async () => {
    fs.copyFileSync(files.this, archive);
    await openWindow('newcomer');
    const [command] = text.commandsOf('On a Mac').at(-1);
    await type(command);
    check(fs.existsSync(path.join(folder, 'scripts', 'install.sh')) && !fs.existsSync(path.join(folder, '.git')), `In ${folder}: ${fs.readdirSync(folder).join(', ')}`);
    return `$ ${command}`;
  }, { needs: [node, versions] });

  await report.point('The README names the command that installs', () => {
    check(text.all.some((section) => section.text.includes(INSTALL)), `Nothing in it says "${INSTALL}". Its quick start still has ${text.commandsOf('Build and run on either system')[0].join(', ')}.`);
  });

  const installed = 'Install it with one command';
  await report.point(installed, async () => {
    const answer = await agree(terminal, INSTALL);
    check(answer.status === 0 && RUNS.test(answer.output), said(answer));
    return `${said(answer)}\nafter ${answer.seconds.toFixed(0)} s. ${runsHere(folder)}`;
  }, { needs: unpacked });

  const ready = 'Open it and set it up, with T3 there';
  let mine;
  await report.point(ready, async () => {
    const seen = await setUp('1-newcomer');
    mine = await holding();
    return `${seen}\nIt holds:\n${mine}`;
  }, { needs: [installed, t3Open, 'Chrome is there'] });

  /** A new ask in T3, which has to show up on the page that was open all the time. */
  const showsUp = async (name) => {
    const shown = await page.locator('[data-card-id]').count();
    const from = Date.now();
    const id = await t3.thread({ title: name, project: 'Website', text: `${name}, please.`, steps: [{ say: `That is ready.\n\nNEEDS YOU\nNeeds operator: Say yes to ${name}\nDefault: it waits` }] });
    await page.waitForFunction((count) => document.querySelectorAll('[data-card-id]').length > count, shown, { timeout: 60_000 }).catch(async () => {
      await shot('open-page-stands-still');
      throw new Error(`"${name}" did not show up on the page that was open all the time.`);
    });
    return { id, words: `A new ask was on the open page ${((Date.now() - from) / 1000).toFixed(1)} s after it was started.` };
  };

  let first;
  const updated = 'Update it with a newer archive';
  await report.point(updated, async () => {
    first = await build();
    // What Finder leaves in each folder a person looked into. It is no change of theirs.
    for (const at of ['', 'scripts', 'server/src']) fs.writeFileSync(path.join(folder, at, '.DS_Store'), 'made up');
    fs.copyFileSync(files.newer, archive);
    await comeBack('update', folder);
    const silence = watchSilence();
    const answer = await agree(terminal, update());
    const away = await silence();
    check(answer.status === 0 && RUNS.test(answer.output), said(answer));
    check((await build()) !== first, `The old version still runs.\n${said(answer)}`);
    check(fs.readFileSync(path.join(folder, 'README.md'), 'utf8').endsWith('A newer version.\n'), 'The files in the folder are still the old ones.');
    await holdsStill(mine, answer);
    await shot('2-updated-while-open');
    const { words } = await showsUp('Shorten the welcome mail');
    await opens('3-updated');
    return `$ ${update()}\n${said(answer)}\nafter ${answer.seconds.toFixed(0)} s, of which ${APP} did not answer for ${away} s. ${runsHere(folder)}. ${words}`;
  }, { needs: ready });

  await report.point('Go back to the version before', async () => {
    await addRule('from after');
    const answer = await agree(terminal, back());
    check(answer.status === 0, said(answer));
    check((await build()) === first, `Another version runs.\n${said(answer)}`);
    await holdsStill(mine, answer);
    await opens('4-went-back');
    return `$ ${back()}\n${said(answer)}\n${runsHere(folder)}`;
  }, { needs: updated });

  await report.point('A version that does not start goes back by itself', async () => {
    const running = await build();
    fs.copyFileSync(files.broken, archive);
    const silence = watchSilence();
    const answer = await agree(terminal, update());
    const away = await silence();
    check(answer.status !== 0 && /the old one runs again/.test(answer.output), said(answer));
    check((await build()) === running, `Another version runs.\n${said(answer)}`);
    await holdsStill(mine, answer);
    await opens('5-after-the-broken-one');
    return `${said(answer)}\n${APP} did not answer for ${away} s. ${runsHere(folder)}`;
  }, { needs: ready });

  await report.point(`After all that an answer typed in ${APP} still reaches the agent`, async () => {
    const card = await cardOf(threads['one-ask']);
    const past = await (await t3.connect()).thread(threads['one-ask']);
    t3.script(threads['one-ask'], [{ say: 'Headline 1 is on the page now.\n\nDONE\nNeeds operator: none\nDefault: none' }]);
    await answerCard(page, BASE, card.id, 'Headline 1, please.', { shot: (name) => shot(`6-${name}`) });
    const now = await t3.settled(threads['one-ask'], past.runs.length, 45);
    const got = now.messages.filter((one) => one.role === 'user').at(-1)?.text ?? '';
    check(got.includes('Headline 1, please.'), `T3 shows as the last message of the person: ${got}`);
    return `T3 got "${got.split('\n')[0]}"`;
  }, { needs: ready });

  // ---- Moving, starting over and leaving ----

  /** The commands of that section, in its order: move, start over, remove. */
  const leaving = () => text.commandsOf(`Move, start over or remove ${APP}`).flat();
  let place = folder;
  let last;
  const moved = 'Move it to another folder';
  await report.point(moved, async () => {
    last = await holding();
    const [command] = leaving();
    const answer = await agree(terminal, command);
    check(answer.status === 0, `$ ${command}\n${said(answer)}`);
    place = command.split(' ').at(-1).replace('~', home);
    check(!fs.existsSync(folder), `${folder} is still there: ${fs.existsSync(folder) && fs.readdirSync(folder).join(', ')}\n${said(answer)}`);
    await holdsStill(last, answer);
    await opens('7-moved');
    return `$ ${command}\n${said(answer)}\n${runsHere(place)}`;
  }, { needs: ready });

  await report.point('Start over with an empty inbox, and take the old one back', async () => {
    await type(`cd ${JSON.stringify(place)}`);
    const [, command] = leaving();
    const answer = await agree(terminal, command);
    check(answer.status === 0, `$ ${command}\n${said(answer)}`);
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-onboarding]').waitFor({ timeout: 20_000 });
    await shot('8-started-over');
    const undo = /run: (sh scripts\/start-over\.sh --with \S+)/.exec(answer.output)?.[1];
    check(undo, `It does not say how to take the old inbox back.\n${said(answer)}`);
    const again = await agree(terminal, undo);
    check(again.status === 0, `$ ${undo}\n${said(again)}`);
    await holdsStill(last, again);
    await opens('9-took-it-back');
    return `$ ${command}\n${said(answer)}\n$ ${undo}\n${said(again)}`;
  }, { needs: ready });

  const removed = 'Remove it, and keep what is mine';
  let kept;
  await report.point(removed, async () => {
    const command = leaving()[2];
    const answer = await agree(terminal, command, { asks: /Remove .*\[y\/N\]/, word: 'y' });
    kept = /What is yours is in (.*)/.exec(answer.output)?.[1]?.trim();
    const files = ['Library/LaunchAgents', 'Library/Logs', '.config'].flatMap((dir) => fs.readdirSync(path.join(home, dir)).filter((name) => /command-inbox|dusk/i.test(name)).map((name) => `~/${dir}/${name}`));
    const left = [...files, ...(fs.existsSync(place) ? [`${place} with ${fs.readdirSync(place).join(', ')}`] : []), ...(job() ? ['the login service'] : []), ...(listener() ? ['a program that still answers'] : [])];
    check(answer.status === 0 && left.length === 0, `${left.length > 0 ? `Left on this Mac: ${left.join(', ')}` : 'It failed.'}\n${said(answer)}`);
    check(kept && fs.existsSync(path.join(kept, 'data', 'command-inbox.sqlite')), `There is no inbox in ${kept}.\n${said(answer)}`);
    return `$ ${command}\n${said(answer)}`;
  }, { needs: ready });

  await report.point('Install it again, with that inbox', async () => {
    fs.copyFileSync(files.this, archive);
    await comeBack('again');
    await type(text.commandsOf('On a Mac').at(-1)[0]);
    const answer = await agree(terminal, INSTALL);
    check(answer.status === 0, said(answer));
    const take = `sh scripts/start-over.sh --with ${JSON.stringify(kept)}`;
    const again = await agree(terminal, take);
    check(again.status === 0, `$ ${take}\n${said(again)}`);
    await holdsStill(last, again);
    await opens('10-installed-again');
    fs.rmSync(kept, { recursive: true });
    return `$ ${take}\n${said(again)}\n${runsHere(folder)}`;
  }, { needs: removed });

  // ---- Those who came before the update command ----

  /** Installs the last version without the command by its own README, and then follows today's. */
  const fromBefore = async (kind, name, { place, unpack, renew }) => {
    const there = `${kind} from before the update command`;
    let old;
    let held;
    await report.point(there, async () => {
      await takeAway(home);
      fs.rmSync(folder, { recursive: true, force: true });
      threads = { ...threads, 'one-ask': await t3.thread({ title: 'Pick the picture for the home page', project: 'Website', text: 'Two pictures, please.', steps: [{ say: 'Both are ready.\n\nNEEDS YOU\nNeeds operator: Pick picture 1 or picture 2\nDefault: picture 1' }] }) };
      await openWindow(name);
      await unpack();
      const its = readme(path.join(place, 'README.md'));
      const lines = [
        `cd ${JSON.stringify(place)}`,
        ...its.commandsOf('On a Mac')[1],
        ...its.commandsOf('Build and run on either system')[0].slice(0, 2),
        its.commandsOf(`Keep ${APP} running`)[0][0],
      ];
      for (const line of lines) await type(line);
      check((await waitFor(true)) !== null, `It does not answer half a minute after its install. launchd says ${JSON.stringify(job())}.`);
      const seen = await setUp(name);
      held = await holding();
      old = await build();
      return `${lines.map((line) => `$ ${line}`).join('\n')}\n${seen}\nIt holds:\n${held}\n${runsHere(place)}`;
    }, { needs: [versions, t3Open, 'Chrome is there'] });
    const renewed = `${kind}: update as the README says`;
    await report.point(renewed, async () => {
      const silence = watchSilence();
      const { command, answer } = await renew();
      const away = await silence();
      check(answer.status === 0 && RUNS.test(answer.output), `$ ${command}\n${said(answer)}`);
      check((await build()) !== old, `The old version still runs.\n${said(answer)}`);
      await holdsStill(held, answer);
      await opens(`${name}-updated`);
      return `$ ${command}\n${said(answer)}\nafter ${answer.seconds.toFixed(0)} s, of which ${APP} did not answer for ${away} s. ${runsHere(place)}`;
    }, { needs: there });
    await report.point(`${kind}: go back`, async () => {
      await type(`cd ${JSON.stringify(place)}`);
      const answer = await agree(terminal, back());
      check(answer.status === 0, said(answer));
      check((await build()) === old, `Another version runs.\n${said(answer)}`);
      await holdsStill(held, answer);
      return `${said(answer)}\n${runsHere(place)}`;
    }, { needs: renewed });
  };

  const section = 'A copy from before this command';
  const origin = path.join(temp, 'origin.git');
  const checkout = path.join(home, 'Projects', 'dusk');
  await fromBefore('A git checkout', '11-checkout', {
    place: checkout,
    unpack: async () => {
      execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', origin]);
      git('push', '--quiet', origin, `${before}:refs/heads/main`);
      await type(`git clone ${JSON.stringify(origin)} ${JSON.stringify(checkout)}`);
    },
    renew: async () => {
      git('push', '--quiet', origin, 'handed-out:refs/heads/main');
      await comeBack('11-checkout-update', checkout);
      const command = lineIn(section, /`(git pull[^`]+)`/);
      return { command, answer: await agree(terminal, command) };
    },
  });
  await fromBefore('An unpacked archive', '12-archive', {
    place: folder,
    unpack: async () => {
      fs.copyFileSync(files.old, archive);
      await type(text.commandsOf('On a Mac').at(-1)[0]);
    },
    renew: async () => {
      fs.copyFileSync(files.this, archive);
      await comeBack('12-archive-update');
      const [unpack, command] = text.commandsOf(section)[0];
      await type(unpack);
      return { command: `${unpack}\n$ ${command}`, answer: await agree(terminal, command) };
    },
  });

  await report.point('The page met no fault', () => {
    fs.writeFileSync(path.join(out, 'page-faults.txt'), faults.join('\n'));
    const real = realFaults(faults);
    check(real.length === 0, real.join('\n'));
  }, { needs: ready });

  await browser?.close();
  await terminal?.close();
  await t3?.stop();
  await takeAway(home);
}
