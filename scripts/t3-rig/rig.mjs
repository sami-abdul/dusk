#!/usr/bin/env node
// The rig's commands. `node scripts/t3-rig/rig.mjs help` lists them, README.md explains them.
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { addContent, closing } from './lib/content.mjs';
import { MACHINES, ROUTES, Rig, RigError, programs } from './lib/rig.mjs';

const HELP = `Two real, linked T3 servers in containers, "Laptop" and "Studio", with Dusk on Laptop.

Name your rig with --rig <name>, or once with: export T3_RIG=<name>
Point T3_RIG_PROGRAM at T3's program for Linux, or at a folder of versions.

  up [--dusk <folder or commit>] [--laptop-t3 0.1.17] [--studio-t3 0.1.18]
     [--ready] [--no-dusk] [--no-content] [--no-reader] [--allow-insecure-lan]
                              --ready finishes Dusk's setup and pairs both machines
  ready                       the same, on a rig that runs
  status                      addresses, versions and what is cut
  list                        every rig on this host
  down [--keep]               stops the rig and deletes it; --keep keeps its data for the next up

  threads <machine>           what T3 itself lists
  show <machine> <thread>     the messages T3 holds for one thread
  add <machine> "<title>" [--project <name>] [--say "<text>"] [--needs "<ask>"] [--default "<text>"]
     [--fail "<why>"] [--approve "<command>"] [--ask "<question>" --option <a> --option <b>] [--by agent]
  say <machine> <thread> "<text>" [--needs "<ask>"] [--default "<text>"]
                              the agent of that thread posts a message
  write <machine> <thread> "<text>"
                              a person writes in the thread, in T3

  offline <machine>           cuts every address; the machine runs on
  online <machine>
  cut <machine> <route>       route is ${ROUTES.join(', ')}
  restore <machine> <route>
  stop <machine|dusk>         ends T3 on that machine, or Dusk
  start <machine|dusk>
  restart <machine|dusk>
  dusk <folder or commit>     puts another Dusk in the rig; its data stays

  t3 <machine> -- <args>      T3's own command on that machine
  sh <machine>                a shell on that machine
  logs <machine|dusk|agent>   the end of a log

A thread is named by its ID or by its title. ${MACHINES.join(' and ')} are the machines.`;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    rig: { type: 'string' }, dusk: { type: 'string' }, 'laptop-t3': { type: 'string' }, 'studio-t3': { type: 'string' },
    ready: { type: 'boolean' }, 'no-dusk': { type: 'boolean' }, 'no-content': { type: 'boolean' }, 'no-reader': { type: 'boolean' }, 'allow-insecure-lan': { type: 'boolean' },
    keep: { type: 'boolean' }, project: { type: 'string' }, say: { type: 'string' }, needs: { type: 'string' }, default: { type: 'string' },
    fail: { type: 'string' }, approve: { type: 'string' }, ask: { type: 'string' }, option: { type: 'string', multiple: true }, by: { type: 'string' },
    help: { type: 'boolean' },
  },
});
const [command = 'help', ...rest] = positionals;
const out = (text) => console.log(text);
const machine = (name) => {
  const known = MACHINES.find((one) => one === String(name ?? '').toLowerCase());
  if (!known) throw new RigError(`Name a machine: ${MACHINES.join(' or ')}.`);
  return known;
};
const route = (name) => {
  if (!ROUTES.includes(name)) throw new RigError(`Name a route: ${ROUTES.join(', ')}.`);
  return name;
};
const said = (text) => (opt.needs ? `${text}\n\n${closing('NEEDS YOU', opt.needs, opt.default ?? 'none')}` : text);

async function status(rig) {
  const { t3, cut, dusk, insecureLan, reader } = rig.info;
  out(`Rig ${rig.name}`);
  const up = await rig.running('laptop', 'dusk');
  out(`  Dusk    ${rig.duskUrl}  ${dusk ? `${dusk}, ${up ? 'running' : 'stopped'}` : 'not installed'}${insecureLan ? ', plain http to a private address allowed' : ''}`);
  out(`          T3's history reader: ${reader ? 'installed' : 'none, as on a stranger\'s machine'}`);
  for (const one of MACHINES) {
    const running = await rig.running(one, 't3');
    const { environmentId } = running ? await rig.identity(one).catch(() => ({})) : {};
    out(`  ${one === 'laptop' ? 'Laptop' : 'Studio'}  T3 ${t3[one].version}, ${running ? 'running' : 'stopped'}  ${rig.t3Url(one)}  ${environmentId ?? ''}`);
    for (const which of ROUTES) out(`          ${which.padEnd(10)} ${rig.address(one, which).url}${cut[one].includes(which) ? '  CUT' : ''}`);
  }
}

const commands = {
  help: () => out(HELP),
  list: () => {
    for (const name of Rig.names()) {
      const { ports, t3, dusk } = new Rig(name).info;
      out(`${name.padEnd(16)} Dusk http://127.0.0.1:${ports.dusk}  T3 ${t3.laptop.version} and ${t3.studio.version}  ${dusk ?? ''}`);
    }
  },
  versions: () => programs().forEach((one) => out(`${one.version}  ${one.file}`)),
  up: async (rig) => {
    await rig.up({
      laptopT3: opt['laptop-t3'], studioT3: opt['studio-t3'], dusk: opt['no-dusk'] ? null : opt.dusk ?? 'HEAD',
      reader: !opt['no-reader'], insecureLan: Boolean(opt['allow-insecure-lan']), say: out,
    });
    if (!opt['no-content']) {
      out('Adding made-up threads');
      await addContent(rig, out);
    }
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
      ...(opt.say || opt.needs ? [{ say: said(opt.say ?? 'I need one thing from you.') }] : []),
      ...(opt.approve ? [{ approve: { command: opt.approve } }] : []),
      ...(opt.ask ? [{ ask: { question: opt.ask, options: opt.option } }] : []),
      ...(opt.fail ? [{ fail: opt.fail }] : []),
    ];
    out(await rig.thread(machine(name), { title, project: opt.project, steps: steps.length ? steps : undefined, by: opt.by, approvals: Boolean(opt.approve) }));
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
  offline: async (rig, name) => { for (const one of ROUTES) await rig.cut(machine(name), one); },
  online: async (rig, name) => { for (const one of ROUTES) await rig.restore(machine(name), one); },
  cut: (rig, name, which) => rig.cut(machine(name), route(which)),
  restore: (rig, name, which) => rig.restore(machine(name), route(which)),
  stop: (rig, name) => (name === 'dusk' ? rig.stopDusk() : rig.stopT3(machine(name))),
  start: (rig, name) => (name === 'dusk' ? rig.startDusk() : rig.startT3(machine(name))),
  restart: async (rig, name) => { await commands.stop(rig, name); await commands.start(rig, name); },
  dusk: async (rig, source) => {
    if (!source) throw new RigError('Name a built folder or a commit.');
    await rig.stopDusk();
    await rig.installDusk(source, out);
    await rig.startDusk();
    out(rig.duskUrl);
  },
  t3: async (rig, name, ...args) => out(await rig.t3(machine(name), args)),
  sh: (rig, name) => { spawnSync('docker', ['exec', '-it', '-w', '/home/dana', rig.container(machine(name)), 'bash'], { stdio: 'inherit' }); },
  logs: async (rig, name) => {
    if (name === 'agent') return out(await rig.exec('laptop', ['tail', '-n', '60', '/rig-agent/agent.log']));
    return out(await rig.exec(name === 'dusk' ? 'laptop' : machine(name), ['tail', '-n', '80', `/home/dana/${name === 'dusk' ? 'dusk' : 't3'}.log`]));
  },
};

const free = new Set(['help', 'list', 'versions']);
let rig;
try {
  if (opt.help || !commands[command]) {
    if (!opt.help) console.error(`There is no command "${command}".\n`);
    out(HELP);
    process.exitCode = opt.help ? 0 : 1;
  } else {
    if (!free.has(command)) {
      rig = new Rig(opt.rig ?? process.env.T3_RIG);
      if (command !== 'up' && command !== 'down') void rig.info;
    }
    await commands[command](...(rig ? [rig] : []), ...rest);
  }
} catch (error) {
  console.error(error instanceof RigError ? error.message : error);
  process.exitCode = 1;
} finally {
  rig?.close();
}
