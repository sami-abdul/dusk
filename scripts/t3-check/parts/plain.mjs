/** Questions in plain words, without closing lines, without a plan that reads and without the history reader. */
import { randomUUID } from 'node:crypto';
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { label, sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';

export const title = 'Questions in plain words';

const SECOND = 'Small it is, and it is in the basket.\n\nShould I order it today, or wait until Monday?';
const FORM = (...then) => ({ ask: { question: 'Which size?', options: ['Small', 'Large'], then } });

export async function run({ report, rig, scene }) {
  if (!(await begin({ report, scene }))) return;
  await rig.wantAlerts();

  const short = (id) => String(id).replace(/[0-9a-f-]{20,}/g, '…').slice(0, 60);
  /** T3's own word on a thread: who wrote in it, in which run, and how each run went. */
  const t3Says = async (machine, id) => {
    const client = await rig.client(machine);
    const row = (await client.list()).threads.find((one) => one.id === id);
    const { messages, runs } = await client.thread(id);
    const n = new Map(runs.map((one) => [one.id, one.ordinal]));
    return JSON.stringify({ opened: `${row.createdBy} over ${row.creationSource}`, personWrote: row.latestUserAuthoredMessageAt,
      runs: runs.map((one) => `${one.ordinal} ${one.status}`),
      messages: messages.map((m) => `[run ${n.get(m.runId) ?? '-'}] ${m.role} by ${m.createdBy} over ${m.creationSource}${m.senderThreadId ? ' FROM A THREAD' : ''} ${short(m.id)}: ${m.text.replace(/\s+/g, ' ').slice(0, 50)}`) });
  };
  const press = async (name) => {
    const card = await scene.cardOf(name);
    const { requestId, mark, questions } = card.metadata.t3Question;
    const answers = Object.fromEntries(questions.map(({ id }) => [id, { picks: [0], own: null }]));
    await rig.dusk(`/api/cards/${encodeURIComponent(card.id)}/answer`, { method: 'POST', body: { requestId, mark, answers } });
  };
  /** Waits until the card of a thread is about the order, and says after how long. Without one it says what there is instead. */
  const second = async (name, within = 25) => {
    const from = Date.now();
    let last;
    while (Date.now() - from < within * 1000) {
      const card = await scene.cardOf(name).catch((error) => { last = error.message; return null; });
      if (card) {
        last = `${card.title} / ${card.summary} / ${(card.items ?? []).map(({ ask }) => ask).join(' | ')}`;
        if (/order it today/.test(JSON.stringify([card.title, card.summary, card.items]))) return `card after ${((Date.now() - from) / 1000).toFixed(1)} s, kind ${card.kind}, "${String(card.summary).slice(0, 90)}"`;
      }
      await sleep(400);
    }
    throw new Error(`no such card after ${within} s, but: ${String(last).slice(0, 200)}`);
  };
  const point = (machine, what, name, work, wanted = true) => report.point(`${label(machine)}: ${what}`, async () => {
    const full = `${name} ${machine}`;
    const id = await work(full);
    const got = await second(full).then((is) => ({ is }), (error) => ({ not: error.message }));
    scene.threads.get(full).shows = null;
    const told = `${got.is ?? got.not}\n${await t3Says(machine, id)}`;
    check(Boolean(got.is) === wanted, told);
    return told;
  });

  for (const machine of ['laptop', 'studio']) {
    await point(machine, 'A. opened by an agent, form answered in Dusk, then the question in the same run', 'Chairs', async (name) => {
      const id = await scene.add(machine, name, [FORM({ say: SECOND })], { by: 'agent', alerts: null });
      await scene.shows(name, 'card');
      await press(name);
      await rig.settled(machine, id, 0);
      return id;
    });
    await point(machine, 'B. opened by an agent, form answered in T3, then the question in the same run', 'Tables', async (name) => {
      const id = await scene.add(machine, name, [FORM({ say: SECOND })], { by: 'agent', alerts: null });
      await scene.shows(name, 'card');
      await rig.answer(machine, id, 'Small');
      return id;
    });
    await point(machine, 'C. opened by an agent, form answered in Dusk, run over, the person writes, then the question', 'Lamps', async (name) => {
      const id = await scene.add(machine, name, [FORM({ say: 'Small it is.' })], { by: 'agent', alerts: null });
      await scene.shows(name, 'card');
      await press(name);
      await rig.settled(machine, id, 0);
      await rig.message(machine, id, 'And the order?', { steps: [{ say: SECOND }] });
      return id;
    });
    await point(machine, 'D. opened by an agent, form answered in Dusk, run over, T3 command writes, then the question', 'Sofas', async (name) => {
      const id = await scene.add(machine, name, [FORM({ say: 'Small it is.' })], { by: 'agent', alerts: null });
      await scene.shows(name, 'card');
      await press(name);
      await rig.settled(machine, id, 0);
      await rig.message(machine, id, 'And the order?', { by: 'command', steps: [{ say: SECOND }] });
      return id;
    });
    await point(machine, 'E. opened by an agent, form answered in Dusk, run over, the AGENT writes again, then the question (by the rule no card)', 'Desks', async (name) => {
      const id = await scene.add(machine, name, [FORM({ say: 'Small it is.' })], { by: 'agent', alerts: null });
      await scene.shows(name, 'card');
      await press(name);
      const { runs } = await rig.settled(machine, id, 0);
      rig.script(machine, id, [{ say: SECOND }], 'And the order?');
      await rig.thread(machine, { title: `Ask again ${name}`, project: 'Docs', steps: [
        { tool: 't3_thread_send', input: { threadId: id, message: 'And the order?' } }, { say: 'I asked it.' }] });
      await rig.settled(machine, id, runs.at(-1).ordinal);
      return id;
    }, false);
    await point(machine, 'F. opened by the person, both questions in plain words, the first answered in Dusk', 'Beds', async (name) => {
      const id = await scene.add(machine, name, [{ say: 'I found two sizes.\n\nWhich one do you want, the small or the large one?' }], { alerts: null });
      await scene.shows(name, 'card');
      const card = await scene.cardOf(name);
      rig.script(machine, id, [{ say: SECOND }]);
      const body = { message: 'The small one.', clientRequestId: randomUUID(), expectedAskMessageId: card.askMessageId, attachments: [] };
      const said = await rig.dusk(`/api/cards/${encodeURIComponent(card.id)}/reply`, { method: 'POST', body }).catch((error) => ({ error: `${error.status} ${error.message}` }));
      if (said.error) { throw new Error(`Dusk did not take the answer: ${said.error}`); }
      else await rig.settled(machine, id, 1);
      return id;
    });
    await point(machine, 'G. opened by an agent, first question in plain words (by the rule no card)', 'Shelves', (name) =>
      scene.add(machine, name, [{ say: SECOND }], { by: 'agent', alerts: null }), false);
    await point(machine, 'H. opened by an agent, the person writes in T3, then the question', 'Doors', async (name) => {
      const id = await scene.add(machine, name, [{ say: 'I found two sizes. Which one do you want?' }], { by: 'agent', alerts: null });
      await rig.message(machine, id, 'The small one.', { steps: [{ say: SECOND }] });
      return id;
    });
    await point(machine, 'I. as A, with closing lines instead, to hold it against', 'Rugs', async (name) => {
      const id = await scene.add(machine, name, [FORM({ say: `Small it is.\n\n${closing('NEEDS YOU', 'Say if I should order it today', 'it waits')}` })], { by: 'agent', alerts: null });
      await scene.shows(name, 'card');
      await press(name);
      await rig.settled(machine, id, 0);
      return id;
    });
  }
}
