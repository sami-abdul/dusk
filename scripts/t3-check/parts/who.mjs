/** A table for people: who opened a thread, who began the turn, how its agent asks, and whether a card comes. */
import { closing } from '../../t3-rig/lib/content.mjs';
import { label, sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';

export const title = 'Who opened it, who began the turn, and how it asks';

const WORK = 'Small it is, and it is in the basket.';
const PLAIN = `${WORK}\n\nShould I order it today, or wait until Monday?`;
const LINES = `${WORK}\n\n${closing('NEEDS YOU', 'Say if I should order it today', 'it waits')}`;

export async function run({ report, rig, scene }) {
  if (!(await begin({ report, scene }))) return;
  await rig.wantAlerts();
  const machine = 'laptop';
  const rows = [];

  const has = async (name) => {
    const card = await scene.cardOf(name).catch(() => null);
    return card && /order it today/.test(JSON.stringify([card.title, card.summary, card.items])) ? card : null;
  };
  const look = async (name, within) => {
    const from = Date.now();
    while (Date.now() - from < within * 1000) {
      if (await has(name)) return `card after ${((Date.now() - from) / 1000).toFixed(1)} s`;
      await sleep(400);
    }
    return 'NO CARD';
  };
  const said = async (id) => {
    const { messages, runs } = await (await rig.client(machine)).thread(id);
    const n = new Map(runs.map((one) => [one.id, one.ordinal]));
    return messages.map((m) => `${n.get(m.runId) ?? '-'}:${m.role === 'user' ? `${m.createdBy}/${m.creationSource}${m.senderThreadId ? '/thread' : ''}` : 'says'}`).join(' ');
  };
  /** The agent of a thread of its own writes to this one, with T3's tool. */
  const byAgent = async (id, words) => {
    const { runs } = await (await rig.client(machine)).thread(id);
    await rig.thread(machine, { title: `Tell the other one ${id.slice(0, 6)} ${words.slice(0, 12)}`, project: 'Docs', steps: [
      { tool: 't3_thread_send', input: { threadId: id, message: words } }, { say: 'I told it.' }] });
    await rig.settled(machine, id, runs.at(-1).ordinal);
  };
  const helper = (name) => [
    { tool: 'delegate_task', input: { task: `Look up the price for ${name}.`, mode: 'async' }, script: [{ wait: 5000 }, { say: `It costs 40 euros.\n\n${closing('DONE')}` }] },
    { say: 'A helper looks up the price.' },
  ];
  const START = {
    "T3's command": async (id, _, ask) => rig.message(machine, id, 'And the order?', { by: 'command', steps: [{ say: ask }] }),
    'another agent': async (id, _, ask) => { rig.script(machine, id, [{ say: ask }]); await byAgent(id, 'And the order?'); },
    'its own helper is done': async (id, name, ask) => {
      const { runs } = await (await rig.client(machine)).thread(id);
      rig.script(machine, id, [{ say: ask }]);
      await rig.settled(machine, id, runs.at(-1).ordinal, 90);
    },
  };
  const OPEN = {
    'the person': (name, first) => scene.add(machine, name, first, { alerts: null }),
    "T3's command": (name, first) => scene.add(machine, name, first, { by: 'command', alerts: null }),
    'an agent, nobody wrote': (name, first) => scene.add(machine, name, first, { by: 'agent', alerts: null }),
    'an agent, the person wrote before': async (name, first) => {
      const id = await scene.add(machine, name, [{ say: 'I begin.' }], { by: 'agent', alerts: null });
      await rig.message(machine, id, 'How far are you?', { steps: first });
      return id;
    },
  };
  let n = 0;
  for (const [opened, open] of Object.entries(OPEN)) for (const [began, start] of Object.entries(START)) for (const [how, ask] of [['plain words', PLAIN], ['closing lines', LINES]]) {
    const name = `Order number ${++n}`;
    await report.point(`opened by ${opened} | turn begun by ${began} | ${how}`, async () => {
      const id = await open(name, began === 'its own helper is done' ? helper(name) : [{ say: 'Half of it is done.' }]);
      await start(id, name, ask);
      const got = await look(name, 12);
      const row = `${got} | ${await said(id)}`;
      rows.push([opened, began, how, got]);
      return row;
    });
  }
  // What takes a card away that waits for the person.
  for (const [who, write] of Object.entries({
    "T3's command": (id) => rig.message(machine, id, 'Worker 3 is done.', { by: 'command', steps: [{ say: 'Noted.' }] }),
    'another agent': async (id) => { rig.script(machine, id, [{ say: 'Noted.' }]); await byAgent(id, 'Worker 3 is done.'); },
  })) for (const [how, ask] of [['plain words', PLAIN], ['closing lines', LINES]]) {
    const name = `Order number ${++n}`;
    await report.point(`a card (${how}) in the person's own thread, then ${who} writes and the agent says "Noted."`, async () => {
      const id = await scene.add(machine, name, [{ say: ask }], { alerts: null });
      const first = await look(name, 12);
      await write(id);
      await sleep(4000);
      const after = (await has(name)) ? 'the card stays' : 'THE CARD IS GONE';
      rows.push(['the person', `then ${who}`, how, `${first}, ${after}`]);
      return `${first}, then ${after} | ${await said(id)}`;
    });
  }
  console.log(`\nTABLE\n${rows.map((row) => `TABLE | ${row.join(' | ')} |`).join('\n')}\n`);
}
