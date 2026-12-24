/** Threads and cards of both machines for ten minutes, while a person and the agents use them. */
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { label, sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';
import { seconds } from '../lib/scene.mjs';
import { Watch } from '../lib/watch.mjs';

export const title = 'Threads and cards stay, and answers arrive';

const BOTH = ['laptop', 'studio'];
/** More steps than T3 looks at when Dusk asks it about a thread. */
const LONG_WORK = Array.from({ length: 80 }, (_, i) => ({ command: `ls shelf-${i}` }));
const WHERE = { laptop: `the computer ${APP} runs on`, studio: 'the linked machine' };

export async function run({ report, rig, scene, minutes, out }) {
  if (!(await begin({ report, scene }))) return;
  await rig.wantAlerts();
  const from = Date.now();
  // The browser first: without one the part ends here, and no watch is left behind.
  const page = await Page.open(rig.duskUrl, out);
  const watch = new Watch(scene);

  /** Every message a person sent with these words, in all threads of both machines. */
  const arrivals = async (words) => {
    const found = [];
    for (const machine of BOTH) {
      const client = await rig.client(machine);
      const { threads, archivedThreads } = await client.threads();
      for (const { id } of [...threads, ...archivedThreads]) {
        const { messages } = await client.thread(id);
        found.push(...messages.filter((one) => one.role === 'user' && one.text.includes(words)).map(() => id));
      }
    }
    return found;
  };

  /** Answers a card on the page, up to the end of the turn that this starts, and sends the same twice more. */
  const answer = async (machine, name, words, picture) => {
    const { id } = scene.threads.get(name);
    const card = await scene.cardOf(name);
    rig.script(machine, id, [{ say: `I do that now.\n\n${closing('DONE')}` }]);
    scene.threads.get(name).shows = null;
    const sent = await page.answer(card.id, words, picture).catch((error) => {
      // It stays as it is, a card that nobody answered.
      scene.threads.get(name).shows = 'card';
      throw error;
    });
    // The page sends the same once more, as when the first answer got lost on the way.
    const again = () => rig.dusk(sent.path, { method: sent.method, body: sent.body }).then(() => 'taken', (error) => error.status ?? error.message);
    const answers = [await again()];
    await rig.settled(machine, id, 1).catch(async (error) => {
      throw new Error(`${error.message}\nThe card says:\n${await page.words()}`);
    });
    const took = await scene.shows(name, 'thread');
    answers.push(await again());
    await sleep(2000);
    const found = await arrivals(words);
    check(found.length === 1 && found[0] === id, `${found.length} threads got it, ${found.filter((one) => one === id).length} times the right one. ${APP} said to the repeated ones: ${answers.join(', ')}.`);
    await scene.shows(name, 'thread');
    return `The card went ${took.toFixed(1)} s after the agent was done. The same answer sent twice more was not posted again (${answers.join(', ')})`;
  };

  try {
    await watch.start();
    for (const machine of BOTH) {
      const [name, words] = machine === 'laptop' ? ['Name the new shop', 'Call it Harbour Lane.'] : ['Name the new boat', 'Call it Little Wren.'];
      await report.point(`An answer on a card of ${WHERE[machine]} reaches its thread exactly once`, async () => {
        await scene.newAsk(machine, name);
        await scene.alerted([name]);
        return answer(machine, name, words, `answer-${machine}`);
      });
    }

    for (const machine of BOTH) {
      const [name, words] = machine === 'laptop' ? ['Hang up the sign', 'Hang it over the door.'] : ['Hang up the flag', 'Hang it at the back.'];
      // One is answered when the turn is over, the other in the middle of it. T3 leaves the ask out of a read both times.
      const early = machine === 'studio';
      await report.point(`A card of ${WHERE[machine]} stays while its agent works on for long, and takes an answer${early ? ' meanwhile' : ' after that'}`, async () => {
        const id = await scene.add(machine, name, [
          { say: `The nails are here.\n\n${closing('NEEDS YOU', 'Say where it goes', 'it waits')}` }, { say: 'I sweep the floor meanwhile.' }, ...LONG_WORK,
          ...(early ? [{ wait: 20_000 }] : []),
        ], { alerts: 1, wait: !early });
        await sleep(5000);
        await scene.shows(name, 'card', 5);
        await scene.alerted([name]);
        const took = await answer(machine, name, words, `long-${machine}`);
        const { runs, messages } = await (await rig.client(machine)).thread(id);
        const answeredAt = messages.find((one) => one.role === 'user' && one.text.includes(words)).createdAt;
        check((answeredAt < runs[0].completedAt) === early, `The answer came at ${answeredAt}, and the work ended at ${runs[0].completedAt}.`);
        return took;
      });
    }

    for (const machine of BOTH) {
      const name = machine === 'laptop' ? 'Pack the boxes' : 'Load the van';
      await report.point(`A run that fails on ${WHERE[machine]} has a card and one alert, and both say why`, async () => {
        const why = 'The tool stopped with code 137.';
        await scene.add(machine, name, [{ say: 'I have begun.' }, { fail: why }], { alerts: 1 });
        const took = await scene.shows(name, 'card');
        const { summary } = await scene.cardOf(name);
        await scene.alerted([name]);
        const [{ title, body }] = scene.alertsOf(name);
        check(summary.includes(why) && body.includes(why), `The card says "${summary}", and the alert "${title}: ${body}".`);
        return `the card came after ${took.toFixed(1)} s, with the alert "${title}: ${body}"`;
      });
    }

    for (const machine of BOTH) {
      const name = machine === 'laptop' ? 'Ask the printer for a price' : 'Ask the harbour for a place';
      await report.point(`What an agent opened on ${WHERE[machine]} shows from the person's first message there on`, async () => {
        const id = await scene.add(machine, name, [{ say: `I found two of them.\n\n${closing('NEEDS YOU', 'Choose one of the two', 'the first one')}` }], { by: 'agent' });
        await scene.shows(name, 'nothing');
        // The agent that opened it gets this one. A card would be here by then, or in the alerts.
        await sleep(5000);
        await scene.complete(0);
        Object.assign(scene.threads.get(name), { shows: null, alerts: 1 });
        await rig.message(machine, id, 'Which one is cheaper?', { steps: [{ say: `The second one.\n\n${closing('NEEDS YOU', 'Say if I may book it', 'it waits')}` }] });
        const took = await scene.shows(name, 'card');
        const asks = (await scene.cardOf(name)).items.map(({ ask }) => ask);
        check(asks.join() === 'Say if I may book it', `The card asks: ${asks.join(', ')}`);
        await scene.alerted([name]);
        return `the card came after ${took.toFixed(1)} s`;
      });
    }

    const snoozed = [];
    for (const machine of BOTH) {
      const name = machine === 'laptop' ? 'Book the bus' : 'Book the ferry';
      await report.point(`A card of ${WHERE[machine]} that is snoozed in ${APP} goes away`, async () => {
        await scene.newAsk(machine, name);
        await scene.alerted([name]);
        await scene.put(name, 'snoozed');
        snoozed.push(name);
      });
    }
    await report.point('A thread that is snoozed in T3 loses its card', async () => {
      await scene.newAsk('studio', 'Order the paint');
      const one = scene.threads.get('Order the paint');
      // Before T3 is told, as the card can be gone before T3's answer is here.
      one.shows = null;
      await rig.mark('studio', one.id, 'snoozed');
      const took = await scene.shows('Order the paint', 'thread');
      snoozed.push('Order the paint');
      return `after ${took.toFixed(1)} s`;
    });

    await report.point('A new project on each machine changes nothing else', async () => {
      await Promise.all(BOTH.map((machine) => rig.project(machine, `Shop in ${label(machine)} street`)));
      await sleep(5000);
      await scene.complete(0);
    });
    await report.point('Restarted, everything is as it was', async () => {
      await scene.stop('dusk');
      await scene.start('dusk');
      const took = await scene.complete();
      return `${took.toFixed(1)} s after the start`;
    });

    await report.point(`Threads and cards of both machines stay for ${minutes} minutes`, async () => {
      while (seconds(from) < minutes * 60) await sleep(1000);
      // What went away is told first, also when the watch has a fault of its own.
      const saw = await watch.end().finally(() => watch.nothingWentAway());
      return `${scene.count()} at the end, ${saw}`;
    });
    await report.point('Every snoozed card stayed away', async () => {
      check(snoozed.length > 0, 'No card could be snoozed.');
      const look = await scene.look();
      const back = snoozed.flatMap((name) => scene.wrong(name, look));
      check(!back.length, back.join(', '));
      return snoozed.join(', ');
    });
    await report.point('Nothing alerted twice', async () => {
      await scene.alerted();
      return `${rig.alerts().length} alerts`;
    });
  } finally {
    watch.close();
    await page.close();
  }
}
