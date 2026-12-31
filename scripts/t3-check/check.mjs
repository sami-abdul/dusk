#!/usr/bin/env node
/**
 * Checks Dusk against two real, linked T3 servers on this computer, and says for each point whether it
 * holds. It starts a rig, fills it with made-up threads and does the parts named, one after another.
 *
 *   node scripts/t3-check/check.mjs [connect,open,drafts,restarts,stay,contract,workstreams,endings,looks,flow] [--dusk <built folder or commit>]
 *     [--laptop <T3 version>] [--studio <T3 version>] [--reader] [--minutes 4] [--out <folder>] [--keep]
 *
 * Laptop is the computer Dusk runs on, Studio the linked machine. A version of T3 is one this computer
 * has, or `latest` or `nightly`, which are downloaded. Without a name they are the newest two that are
 * here, and when there is none the check is skipped. It ends with 1 when a point failed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Report } from '../mac-check/lib/report.mjs';
import { fetchT3 } from '../t3-rig/lib/fetch.mjs';
import { KEPT, NO_PROGRAM, ROUTES, Rig, allPrograms, duskBuild, ensureImage, label, program, programs } from '../t3-rig/lib/rig.mjs';
import { Scene, seconds } from './lib/scene.mjs';

const known = fs.readdirSync(path.join(import.meta.dirname, 'parts')).map((file) => path.basename(file, '.mjs'));
const { values: opt, positionals: [list = 'connect,open,drafts,restarts,stay,contract,workstreams,endings,looks,flow'] } = parseArgs({
  allowPositionals: true,
  options: {
    dusk: { type: 'string', default: '.' }, laptop: { type: 'string' }, studio: { type: 'string' },
    reader: { type: 'boolean' }, minutes: { type: 'string', default: '4' }, out: { type: 'string' }, keep: { type: 'boolean' },
  },
});
const names = list.split(',').filter(Boolean);
if (!names.length || names.some((one) => !known.includes(one))) {
  console.error(`The parts: ${known.join(', ')}. Name one or more, separated by commas.`);
  process.exit(2);
}
const minutes = Number(opt.minutes);
if (!(minutes > 0)) {
  console.error('--minutes takes a number, such as 4.');
  process.exit(2);
}
if (process.env.T3_RIG_PROGRAM && !programs().length) {
  console.error(`T3_RIG_PROGRAM names no T3 program: ${process.env.T3_RIG_PROGRAM}`);
  process.exit(2);
}
const [newest, second = newest] = allPrograms();
if (!newest && !(opt.laptop && opt.studio)) {
  console.log(`Skipped: this computer has no T3 program. ${NO_PROGRAM}`);
  process.exit(0);
}
const parts = await Promise.all(names.map((one) => import(`./parts/${one}.mjs`)));
if (parts.slice(1).some((part) => part.before)) {
  console.error('The part `update` begins with an older version, so it has to come first.');
  process.exit(2);
}
const out = path.resolve(opt.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 't3-check-')));
const report = new Report(parts.map((part) => part.title).join('. '), out);
const rig = new Rig(`check-${process.pid}`);
const scene = new Scene(rig);
const say = (text) => console.log(`          ${text}`);

/** The version of T3 with this name, downloaded when it is not here. */
const t3 = async (wanted, other) => (['latest', 'nightly'].includes(wanted) ? fetchT3(wanted, KEPT) : (wanted ? program(wanted) : other).version);

/** Takes the rig down, once: Docker refuses a second removal while the first runs, and the rest would stay. */
let going;
const down = () => (going ??= rig.down().catch((error) => console.error(error.message)));

// Stopped by hand it takes its rig along, which nobody would look for.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => (opt.keep ? Promise.resolve() : down()).then(() => process.exit(130)));
}

let dusk;
const ready = 'Two linked T3 servers, with threads in every state';
await report.point(ready, async () => {
  const from = Date.now();
  // The version whose data the part `update` begins with.
  const { before } = parts[0];
  let first;
  const versions = {};
  [versions.laptop, versions.studio, , dusk, first] = await Promise.all([
    t3(opt.laptop, newest), t3(opt.studio, second), ensureImage(say), duskBuild(opt.dusk, say), before && duskBuild(before, say),
  ]);
  const got = seconds(from);
  await rig.up({ t3: versions, routes: ROUTES, reader: opt.reader ? 'own' : false, say });
  await scene.meet();
  await scene.fill();
  await rig.installDusk(first ?? dusk);
  await rig.startDusk();
  return `T3 ${versions.laptop} on ${label('laptop')} and ${versions.studio} on ${label('studio')}, ${opt.reader ? 'with' : 'without'} a history reader. Got everything in ${got.toFixed(0)} s`;
});
try {
  if (!report.failed.length) {
    for (const part of parts) {
      console.log(`\n${part.title}\n`);
      try {
        await part.run({ report, rig, scene, dusk, out, minutes });
      } catch (error) {
        // What a part begins with did not work, or the check itself broke. The next part still runs.
        await report.point(`"${part.title}" ran to its end`, () => { throw error; });
      }
    }
  }
  report.finish();
} finally {
  const agents = path.join(rig.agentDir('laptop'), 'agent.log');
  if (fs.existsSync(agents)) fs.copyFileSync(agents, path.join(out, 'agents-laptop.log'));
  for (const [machine, name] of [['laptop', 'dusk'], ['laptop', 't3'], ['studio', 't3']]) {
    const log = path.join(rig.home(machine), `${name}.log`);
    if (fs.existsSync(log)) fs.copyFileSync(log, path.join(out, `${name === 'dusk' ? 'dusk' : `t3-${machine}`}.log`));
  }
  if (opt.keep) say(`The rig is still up: node scripts/t3-rig/rig.mjs status --rig ${rig.name}`);
  else await down();
}
const { points, failed } = report;
console.log(`\n${points.filter((one) => one.state === 'ok').length} of ${points.length} points are ok, ${failed.length} failed. Everything is in ${out}`);
process.exit(failed.length ? 1 : 0);
