/**
 * What Dusk relies on in T3's own interface, asked of both T3 servers without Dusk: who may do what,
 * what is refused and in which words, and what comes in which order. A T3 that changes one of them is
 * found here before anybody's Dusk meets it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP } from '../../lib/product.mjs';
import { Skip, check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { sleep } from '../../t3-rig/lib/rig.mjs';

export const title = `T3 answers as ${APP} relies on`;

const WHERE = { laptop: 'its own computer', studio: 'the linked machine' };
/** T3 reads its repositories again when a list opens more than a minute after the last time. */
const REPOSITORIES_AFTER = 61_000;

export async function run({ report, rig, scene, dusk }) {
  // The list is a part of the version that is checked, where the packages it needs are installed.
  const file = path.join(dusk.folder, 'server', 'src', '__tests__', 't3-contract.ts');

  const thread = async (machine, name, state) => {
    const id = await rig.thread(machine, { title: name, project: 'Old work', steps: [{ say: `That is done.\n\n${closing('DONE')}` }] });
    if (state) await rig.mark(machine, id, state);
    return id;
  };
  const open = (machine) => thread(machine, 'Count the chairs');

  /** The T3 of a machine, as the list asks for it. */
  const t3 = async (machine) => ({
    origin: rig.t3Url(machine),
    code: async (scopes) => (await rig.code(machine, { label: 'Contract', scopes })).credential,
    threads: { open: await open(machine), archived: await thread(machine, 'Count the tables', 'archived'), deleted: await thread(machine, 'Count the lamps', 'deleted') },
    linked: machine === 'laptop' ? scene.ids.studio : null,
    script: async (threadId, steps) => rig.script(machine, threadId, steps),
    answer: async (threadId, text) => rig.answer(machine, threadId, text),
    readRepositories: async () => {
      await sleep(REPOSITORIES_AFTER);
      await (await rig.client(machine)).list();
    },
  });

  await Promise.all(rig.machines.map((machine) => report.point(`The T3 of ${WHERE[machine]} does all that ${APP} relies on`, async () => {
    if (!fs.existsSync(file)) throw new Skip('This version has no list of that.');
    const { contract } = await import(pathToFileURL(file).href);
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
        if (another) await open(machine).then((id) => { under.threads.open = id; }, () => { another = false; });
      }
    }
    // All names come first, as the page of a run cuts a long text off.
    check(!faults.length, [`${faults.length} of ${contract.length} fail:`, ...faults.map(({ name }) => `- ${name}`), ...faults.map(({ name, saw }) => `\n${name}: ${saw}`)].join('\n'));
    return `${contract.length} checks`;
  })));
}
