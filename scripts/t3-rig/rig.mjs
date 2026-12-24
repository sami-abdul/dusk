#!/usr/bin/env node
// The rig's commands. `node scripts/t3-rig/rig.mjs help` lists them, README.md explains them.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { BRAND } from '../../packages/shared/src/brand.ts';
import { addContent, addMany, closing } from './lib/content.mjs';
import { fetchT3 } from './lib/fetch.mjs';
import { KEPT, MACHINES, ROUTES, Rig, RigError, allPrograms, duskBuild, label } from './lib/rig.mjs';

const HELP = `Real, linked T3 servers in containers, "Laptop" and "Studio", with ${BRAND.name} on Laptop.

Name your rig with --rig <name>, or once with: export T3_RIG=<name>
Point T3_RIG_PROGRAM at T3's program for Linux, or at a folder of versions, or get one:

  fetch [latest|nightly|0.1.17]
                              downloads T3 for Linux from its maker's releases, for the rigs of
                              this computer alone

  up [--dusk <folder or commit>] [--ready] [--machines 3] [--t3 studio=0.1.17]
     [--no-dusk] [--no-content] [--no-reader | --own-reader] [--allow-insecure-lan] [--idle 20]
                              --ready finishes ${BRAND.name}'s setup and pairs every machine.
                              It waits while three other rigs run, and a rig that nobody used for
                              20 minutes goes down by itself with its data kept
  ready                       the same, on a rig that runs
  status                      addresses, versions and what is cut
  list                        every rig on this host, and whether it runs
  down [--keep]               stops the rig and deletes it; --keep keeps its data for the next up

  threads <machine>           what T3 itself lists
  show <machine> <thread>     the messages T3 holds for one thread
  add <machine> "<title>" [--project <name>] [--say "<text>"] [--needs "<ask>"] [--default "<text>"]
     [--fail "<why>"] [--approve "<command>"] [--ask "<question>" --option <a> --option <b>]
     [--work <seconds>] [--by command|agent] [--plan <name>]
                              --by command starts it with T3's own command, and --by agent lets
                              another agent start it; without either a person does
  say <machine> <thread> "<text>" [--needs "<ask>"] [--default "<text>"]
                              the agent of that thread posts a message
  write <machine> <thread> "<text>"
                              a person writes in the thread, in T3
  answer <machine> <thread> <allow|deny|"answer">
                              a person answers its approval or question, in T3
  back <machine> <thread> [2] a person goes back to before its last turn, or its last two, in T3
  mark <machine> <thread> <settled|archived|snoozed|unsettled|unarchived|unsnoozed|deleted>

  fill <machine> [5000]       gives the machine that many threads, as after months of work
  plan <machine> "<name>" [--used 20] [--week 35] [--signed-out | --signed-in]
                              adds an agent with a paid plan, or changes how much of it is used
  expect <machine> "<words>" "<text>"
                              every turn there whose prompt has these words is answered with the text

  offline <machine>           cuts every address; the machine runs on
  online <machine>
  cut <machine> <route>       route is ${ROUTES.join(', ')}
  restore <machine> <route>
  slow <machine> <kilobytes a second>
                              its https addresses become that slow; 0 ends it
  code <machine> [--ttl 5m] [--route <route>]
                              a pairing code and link, as T3 prints them there
  unlink <machine>            removes the machine in Laptop's T3
  link <machine>
  stop <machine|dusk>         ends T3 on that machine, or ${BRAND.name}
  start <machine|dusk>
  restart <machine|dusk>
  dusk <folder or commit>     puts another ${BRAND.name} in the rig; its data stays

  alerts [on]                 what ${BRAND.name} sent as alerts, as a browser shows them; "on" turns them on

  t3 <machine> <args>         T3's own command on that machine
  sh <machine>                a shell on that machine
  logs <machine|dusk>         the end of a log

A thread is named by its ID or by a part of its title.`;

// Everything after `t3 <machine>` belongs to T3's own command. The rig's name may stand before either word.
const argv = process.argv.slice(2);
const word = (at) => {
  while (argv[at]?.startsWith('--')) at += argv[at] === '--rig' ? 2 : 1;
  return at;
};
const own = argv[word(0)] === 't3' ? argv.splice(word(word(0) + 1) + 1).filter((one, i) => i > 0 || one !== '--') : [];
const { values: opt, positionals } = parseArgs({
  args: argv, allowPositionals: true,
  options: {
    rig: { type: 'string' }, dusk: { type: 'string' }, machines: { type: 'string' }, t3: { type: 'string', multiple: true },
    'laptop-t3': { type: 'string' }, 'studio-t3': { type: 'string' }, ttl: { type: 'string' }, route: { type: 'string' }, work: { type: 'string' },
    ready: { type: 'boolean' }, 'no-dusk': { type: 'boolean' }, 'no-content': { type: 'boolean' }, 'no-reader': { type: 'boolean' }, 'own-reader': { type: 'boolean' }, 'allow-insecure-lan': { type: 'boolean' },
    idle: { type: 'string' }, keep: { type: 'boolean' }, project: { type: 'string' }, say: { type: 'string' }, needs: { type: 'string' }, default: { type: 'string' },
    fail: { type: 'string' }, approve: { type: 'string' }, ask: { type: 'string' }, option: { type: 'string', multiple: true }, by: { type: 'string' },
    plan: { type: 'string' }, used: { type: 'string' }, week: { type: 'string' }, 'signed-out': { type: 'boolean' }, 'signed-in': { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
const [command = 'help', ...rest] = positionals;
const out = (text) => console.log(text);
// A reader that has seen enough, such as `head`, does not end the command.
process.stdout.on('error', () => undefined);
const machine = (name) => {
  const known = rig.machines.find((one) => one === String(name ?? '').toLowerCase());
  if (!known) throw new RigError(`Name a machine: ${rig.machines.join(', ')}.`);
  return known;
};
/** T3's version for each machine: `--t3 0.1.17` is for all of them, `--t3 studio=0.1.17` for one. */
function versions() {
  const named = Object.fromEntries((opt.t3 ?? []).map((one) => (one.includes('=') ? one.split(/=(.*)/s).slice(0, 2) : ['all', one])));
  const wrong = Object.keys(named).find((one) => one !== 'all' && !MACHINES.includes(one));
  if (wrong) throw new RigError(`There is no machine "${wrong}". Name one of ${MACHINES.join(', ')}.`);
  return Object.fromEntries(MACHINES.map((one) => [one, opt[`${one}-t3`] ?? named[one] ?? named.all]));
}
const route = (name) => {
  if (!ROUTES.includes(name)) throw new RigError(`Name a route: ${ROUTES.join(', ')}.`);
  return name;
};
const said = (text) => (opt.needs ? `${text}\n\n${closing('NEEDS YOU', opt.needs, opt.default ?? 'none')}` : text);

const isDown = async (rig) => rig.over || !(await Rig.active()).includes(rig.name);
const DOWN = 'is down. "up" with the same options as before starts it again with its data.';

async function status(rig) {
  const { t3, cut, dusk, insecureLan, reader } = rig.info;
  out(`Rig ${rig.name}${await isDown(rig) ? ` ${DOWN}` : ''}`);
  const up = await rig.running('laptop', 'dusk');
  out(`  ${BRAND.name.padEnd(6)}  ${rig.duskUrl}  ${dusk ? `${dusk}, ${up ? 'running' : 'stopped'}` : 'not installed'}${insecureLan ? ', plain http to a private address allowed' : ''}`);
  out(`          T3's history reader: ${reader === 'own' ? 'the rig\'s own' : reader ? 'installed' : 'none, as on a stranger\'s machine'}`);
  for (const one of rig.machines) {
    const running = await rig.running(one, 't3');
    const { environmentId } = running ? await rig.identity(one).catch(() => ({})) : {};
    out(`  ${label(one).padEnd(6)}  T3 ${t3[one].version}, ${running ? 'running' : 'stopped'}  ${rig.t3Url(one)}  ${environmentId ?? ''}`);
    for (const which of ROUTES) out(`          ${which.padEnd(10)} ${rig.address(one, which).url}${cut[one].includes(which) ? '  CUT' : ''}`);
  }
}

const commands = {
  help: () => out(HELP),
  list: async () => {
    const active = await Rig.active();
    for (const name of Rig.names()) {
      const { ports, t3, dusk } = new Rig(name).info;
      out(`${name.padEnd(16)} ${active.includes(name) ? 'runs' : 'down'}  ${BRAND.name} http://127.0.0.1:${ports.dusk}  ${dusk ?? 'none'}  T3 ${Object.entries(t3).map(([one, { version }]) => `${one} ${version}`).join(', ')}`);
    }
  },
  versions: () => allPrograms().forEach((one) => out(`${one.version}  ${one.file}`)),
  fetch: async (wanted = 'latest') => {
    out(`Getting T3 ${wanted} from its maker's releases`);
    out(`T3 ${await fetchT3(wanted, KEPT).catch((error) => { throw new RigError(error.message); })}`);
  },
  up: async (rig) => {
    await rig.up({
      t3: versions(), machines: opt.machines === undefined ? undefined : Number(opt.machines), dusk: opt['no-dusk'] ? null : opt.dusk ?? 'HEAD',
      reader: opt['own-reader'] ? 'own' : !opt['no-reader'], insecureLan: Boolean(opt['allow-insecure-lan']), idle: opt.idle === undefined ? undefined : Number(opt.idle.trim() || NaN), say: out,
    });
    if (!opt['no-content']) await addContent(rig, out);
    if (opt.ready) await rig.ready();
    await status(rig);
  },
  ready: (rig) => rig.ready(),
  status,
  down: (rig) => rig.down({ keep: opt.keep }),
  threads: async (rig, name) => {
    const { threads, archivedThreads = [] } = await (await rig.client(machine(name))).threads();
    for (const one of [...threads, ...archivedThreads]) {
      const marks = [
        one.status, one.archivedAt && 'archived', one.settledAt && 'settled', one.snoozedUntil && 'snoozed',
        one.pendingRuntimeRequest && (one.pendingRuntimeRequest.kind === 'user_input' ? 'asks a question' : 'asks for approval'),
        one.lineage?.parentThreadId && 'subagent', `started by ${one.createdBy === 'user' ? 'a person' : 'an agent'}`,
      ].filter(Boolean).join(', ');
      out(`${one.id}  ${one.title}  (${marks})`);
    }
  },
  show: async (rig, name, wanted) => {
    const on = machine(name);
    const { id } = await rig.find(on, wanted);
    const { messages, runs, runtimeRequests } = await (await rig.client(on)).thread(id);
    for (const one of messages) out(`${one.createdAt} ${one.role} (${one.createdBy ?? ''}) ${one.id}\n${one.text}\n`);
    for (const one of runtimeRequests) out(`request ${one.id} ${one.kind ?? ''} ${one.status}`);
    out(`last turn: ${runs.at(-1)?.status ?? 'none'}`);
  },
  add: async (rig, name, title) => {
    if (!title) throw new RigError('Give the thread a title.');
    const steps = [
      ...(opt.work ? [{ wait: Number(opt.work) * 1000 }] : []),
      ...(opt.say || opt.needs ? [{ say: said(opt.say ?? 'I need one thing from you.') }] : []),
      ...(opt.approve ? [{ approve: { command: opt.approve } }] : []),
      ...(opt.ask ? [{ ask: { question: opt.ask, options: opt.option } }] : []),
      ...(opt.fail ? [{ fail: opt.fail }] : []),
    ];
    out(await rig.thread(machine(name), { title, project: opt.project, steps: steps.length ? steps : undefined, by: opt.by, plan: opt.plan, approvals: Boolean(opt.approve), wait: !opt.work }));
  },
  say: async (rig, name, wanted, text) => {
    const on = machine(name);
    if (!text) throw new RigError('Give the message a text.');
    await rig.say(on, (await rig.find(on, wanted)).id, said(text));
  },
  write: async (rig, name, wanted, text) => {
    const on = machine(name);
    if (!text) throw new RigError('Give the message a text.');
    await rig.message(on, (await rig.find(on, wanted)).id, text);
  },
  answer: async (rig, name, wanted, text) => {
    const on = machine(name);
    await rig.answer(on, (await rig.find(on, wanted)).id, text);
  },
  back: async (rig, name, wanted, turns = '1') => {
    const on = machine(name);
    if (!/^[1-9]\d*$/.test(turns)) throw new RigError(`"${turns}" is no number of turns.`);
    await rig.goBack(on, (await rig.find(on, wanted)).id, Number(turns));
  },
  mark: async (rig, name, wanted, state) => {
    const on = machine(name);
    await rig.mark(on, (await rig.find(on, wanted)).id, state);
  },
  fill: (rig, name, count = '5000') => {
    if (!(Number(count) >= 100)) throw new RigError('Name a number of threads, at least 100.');
    return addMany(rig, machine(name), Number(count), out);
  },
  plan: async (rig, name, title) => {
    if (!title) throw new RigError('Name the plan, for example "Shop".');
    const percent = (text) => {
      if (text === undefined) return undefined;
      if (!(Number(text) >= 0 && Number(text) <= 100)) throw new RigError('Say how much is used in percent, from 0 to 100.');
      return Number(text);
    };
    await rig.plan(machine(name), title, {
      used: percent(opt.used), week: percent(opt.week), signedOut: opt['signed-out'] ? true : opt['signed-in'] ? false : undefined,
    });
  },
  expect: (rig, name, words, text) => {
    if (!words || !text) throw new RigError('Give the words to look for and the text to answer with.');
    rig.script(machine(name), null, [{ say: text }], words, true);
  },
  offline: async (rig, name) => { for (const one of ROUTES) await rig.cut(machine(name), one); },
  online: async (rig, name) => { for (const one of ROUTES) await rig.restore(machine(name), one); },
  cut: (rig, name, which) => rig.cut(machine(name), route(which)),
  restore: (rig, name, which) => rig.restore(machine(name), route(which)),
  slow: (rig, name, kb) => {
    if (!(Number(kb) >= 0)) throw new RigError('Say how many kilobytes a second, or 0 for full speed.');
    rig.slow(machine(name), Number(kb));
  },
  code: async (rig, name) => {
    const { credential, pairUrl, expiresAt } = await rig.code(machine(name), { ttl: opt.ttl, route: route(opt.route ?? 'tailscale') });
    out(`${credential}\n${pairUrl}\nuntil ${expiresAt}`);
  },
  unlink: (rig, name) => rig.unlink(machine(name)),
  link: (rig, name) => rig.link(machine(name), out),
  stop: (rig, name) => (name === 'dusk' ? rig.stopDusk() : rig.stopT3(machine(name))),
  start: (rig, name) => (name === 'dusk' ? rig.startDusk() : rig.startT3(machine(name))),
  restart: async (rig, name) => { await commands.stop(rig, name); await commands.start(rig, name); },
  dusk: async (rig, source) => {
    if (!source) throw new RigError('Name a built folder or a commit.');
    // First, so a wrong name or a failed build leaves the one that runs alone.
    const build = await duskBuild(source, out);
    await rig.stopDusk();
    await rig.installDusk(build);
    await rig.startDusk();
    out(rig.duskUrl);
  },
  alerts: async (rig, on) => {
    if (on === 'on') return rig.wantAlerts();
    for (const { at, title, body } of rig.alerts()) out(`${at}  ${title}: ${body.replaceAll('\n', ' ')}`);
  },
  t3: async (rig, name) => out(await rig.t3(machine(name), own)),
  sh: (rig, name) => new Promise((resolve) => {
    spawn('docker', ['exec', '-it', '-w', '/home/dana', rig.container(machine(name)), 'bash'], { stdio: 'inherit' }).on('close', resolve);
  }),
  logs: async (rig, name) => {
    out(await rig.exec(name === 'dusk' ? 'laptop' : machine(name), ['tail', '-n', '80', `/home/dana/${name === 'dusk' ? 'dusk' : 't3'}.log`]));
  },
};

const free = new Set(['help', 'list', 'versions', 'fetch']);
/** Whether the command works on a rig that is there. */
const opens = !free.has(command) && command !== 'up' && command !== 'down';
let rig;
try {
  if (opt.help || !commands[command]) {
    if (!opt.help) console.error(`There is no command "${command}".\n`);
    out(HELP);
    process.exitCode = opt.help ? 0 : 1;
  } else {
    if (!free.has(command)) {
      rig = new Rig(opt.rig ?? process.env.T3_RIG);
      if (opens) {
        void rig.info;
        // Some commands only write a file, and would say nothing about a rig that is not there to read it.
        if (command !== 'status' && await isDown(rig)) throw new RigError(`Rig ${rig.name} ${DOWN}`);
        rig.use();
      }
    }
    await commands[command](...(rig ? [rig] : []), ...rest);
  }
} catch (error) {
  const down = rig && opens && fs.existsSync(rig.file) && await isDown(rig).catch(() => false);
  console.error(down ? `Rig ${rig.name} ${DOWN}` : error instanceof RigError ? error.message : error);
  process.exitCode = 1;
} finally {
  rig?.close();
}
