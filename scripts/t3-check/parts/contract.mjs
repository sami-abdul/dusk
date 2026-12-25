/**
 * What Dusk relies on in T3's own interface, asked of both T3 servers without Dusk: who may do what,
 * what is refused and in which words, and what comes in which order. A T3 that changes one of them is
 * found here before anybody's Dusk meets it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { sleep } from '../../t3-rig/lib/rig.mjs';

export const title = `T3 answers as ${APP} relies on`;

const WHERE = { laptop: 'its own computer', studio: 'the linked machine' };
/** T3 reads its repositories again when a list opens more than a minute after the last time. */
const REPOSITORIES_AFTER = 61_000;

/**
 * The list that lies beside this check, because the rig does what that one asks for. The version that is checked can
 * have an older or a newer one. It lends only the packages that the list needs, which this folder may not have.
 */
async function listWith(packages) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-contract-'));
  try {
    fs.copyFileSync(path.join(import.meta.dirname, '../../../server/src/__tests__/t3-contract.ts'), path.join(folder, 'list.mts'));
    fs.symlinkSync(packages, path.join(folder, 'node_modules'));
    return (await import(pathToFileURL(path.join(folder, 'list.mts')).href)).contract;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** The T3 of each machine, with all that the list asks for. */
export function askable({ rig, scene }) {
  const thread = async (machine, name, { state, by, approvals } = {}) => {
    const id = await rig.thread(machine, { by, title: name, project: 'Old work', approvals, steps: [{ say: `That is done.\n\n${closing('DONE')}` }] });
    if (state) await rig.mark(machine, id, state);
    return id;
  };
  const open = async (machine) => ({ open: await thread(machine, 'Count the chairs'), careful: await thread(machine, 'Count the doors', { approvals: true }) });
  const t3 = async (machine) => ({
    origin: rig.t3Url(machine),
    code: async (scopes) => (await rig.code(machine, { label: 'Contract', scopes })).credential,
    threads: { ...await open(machine), archived: await thread(machine, 'Count the tables', { state: 'archived' }), deleted: await thread(machine, 'Count the lamps', { state: 'deleted' }) },
    linked: machine === 'laptop' ? scene.ids.studio : null,
    script: async (threadId, steps) => rig.script(machine, threadId, steps),
    answer: async (threadId, text) => rig.answer(machine, threadId, text),
    set: async (patch) => { await (await rig.client(machine)).call('server.updateSettings', { patch }); },
    goBack: async (threadId, turns) => rig.goBack(machine, threadId, turns),
    opens: async (by) => thread(machine, by === 'agent' ? 'Count the stools' : 'Count the shelves', { by }),
    readRepositories: async () => {
      await sleep(REPOSITORIES_AFTER);
      await (await rig.client(machine)).list();
    },
    oldWork: async () => {
      const [title, project] = ['Sort the old lists', 'Old work'];
      const root = await rig.thread(machine, { title, project, steps: [
        { tool: 'delegate_task', input: { task: 'Sort the lists from before 2020.' }, script: [{ say: `They are sorted.\n\n${closing('DONE')}` }] },
        { say: `All of them are sorted.\n\n${closing('DONE')}` },
      ] });
      // The subagent ends after the thread that started it, which T3 then wakes once more.
      await rig.quiet(machine);
      const subagent = (await (await rig.client(machine)).list()).threads.find((one) => one.lineage.parentThreadId === root)?.id;
      check(subagent, `T3 lists no subagent of "${title}", so its agent could not start one.`);
      const lists = [];
      for (let i = 1; i <= 26; i++) lists.push(await rig.thread(machine, { title: `List ${i}`, project, text: null }));
      for (const id of [root, ...lists]) await rig.mark(machine, id, 'settled');
      return { settled: lists[0], subagent };
    },
  });
  return { t3, open };
}

export async function run({ report, rig, scene, dusk }) {
  const contract = await listWith(path.join(dusk.folder, 'server', 'node_modules'));
  const { t3, open } = askable({ rig, scene });
  await Promise.all(rig.machines.map((machine) => report.point(`The T3 of ${WHERE[machine]} does all that ${APP} relies on`, async () => {
    const under = await t3(machine);
    const faults = [];
    let another = true;
    for (const { name, check: ask } of contract) {
      try {
        await ask(under);
      } catch (error) {
        faults.push({ name, saw: error.message });
        // A question or a turn it left open would fail the checks after it too, so those get another
        // thread. A T3 that gives none is not asked for one again, as each try can take a minute.
        if (another) await open(machine).then((next) => { Object.assign(under.threads, next); }, () => { another = false; });
      }
    }
    // All names come first, as the page of a run cuts a long text off.
    check(!faults.length, [`${faults.length} of ${contract.length} fail:`, ...faults.map(({ name }) => `- ${name}`), ...faults.map(({ name, saw }) => `\n${name}: ${saw}`)].join('\n'));
    return `${contract.length} checks`;
  })));
}
