/** Messages that agents write for somebody: in Comms under that person, once, and answered in their own thread. */
import { createHash, randomUUID } from 'node:crypto';
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';
import { seconds } from '../lib/scene.mjs';

export const title = 'Drafts show in Comms, once each, and answers reach their thread';

const BOTH = ['laptop', 'studio'];
const WHERE = { laptop: `the computer ${APP} runs on`, studio: 'the linked machine' };
/** The history reader is read every half minute, and T3 takes a while on a busy computer. */
const SOON = 75;

/** What the agent writes for each of these invented people, and whether its message ends with a question. */
const DRAFTS = {
  laptop: [
    { who: 'Dana Reyes', name: 'Answer the question about March', body: 'Hi Dana, the numbers for March are ready. Shall I bring them on Thursday?', asks: true },
    { who: 'Omar Lindt', name: 'Thank the printer', body: 'Hi Omar, thank you for the quick print. All 200 cards arrived today.' },
    { who: 'Tess Marlow', name: 'Move the call with the shop', body: 'Hi Tess, could we move our call to Friday at ten?' },
  ],
  studio: [
    { who: 'Mia Torvald', name: 'Tell Mia about the new server', body: 'Hi Mia, the new server runs since this morning. Nothing changes for you.', asks: true },
    { who: 'Jonas Pell', name: 'Ask Jonas for the logo', body: 'Hi Jonas, could you send me the logo as a large file?' },
    { who: 'Lars Ekdal', name: 'Remind Lars of the invoice', body: 'Hi Lars, invoice 1042 is due on Monday. Here it is once more.' },
  ],
};
const draft = (who, body) => `**Draft for ${who}, WhatsApp**\n\n${body}`;

export async function run({ report, rig, scene, out }) {
  if (!(await begin({ report, scene }))) return;
  const page = await Page.open(rig.duskUrl, out);

  /** The drafts for somebody that wait in Comms. */
  const waiting = async (who) => (await rig.dusk('/api/snapshot')).comms
    .filter((one) => one.direction === 'outbound_draft' && one.state === 'pending_review' && one.contact === who);
  /** Waits until exactly these drafts for somebody wait. Returns the seconds. */
  const waits = async (who, bodies, within = SOON) => {
    const from = Date.now();
    let now;
    do {
      now = (await waiting(who)).map((one) => one.fullText);
      if (JSON.stringify(now) === JSON.stringify(bodies)) return seconds(from);
      await sleep(500);
    } while (seconds(from) < within);
    throw new Error(`After ${within} s ${now.length} drafts for ${who} wait and not ${bodies.length}: ${JSON.stringify(now)}`);
  };
  /** Dusk's answer to a request the page made once already. */
  const again = ({ path, method, body }) => rig.dusk(path, { method, body }).then(() => 'taken', (error) => error.status ?? error.message);
  /** Says that a draft was sent, as the page does it. */
  const confirm = async (who, more = {}) => {
    const [one] = await waiting(who);
    check(one, `No draft for ${who} waits.`);
    return rig.dusk(`/api/comms/${one.id}/confirm`, { method: 'POST', body: {
      action: 'approved_sent', clientRequestId: randomUUID(), expectedBodyHash: createHash('sha256').update(one.fullText).digest('hex'),
      expectedEventId: one.sourceMessageId ?? null, expectedContact: one.contact, expectedChannel: one.channel, ...more,
    } }).then((data) => ({ status: 200, data }), ({ status, data }) => ({ status, data }));
  };
  /** Holds the news that the draft for somebody was sent to have arrived this often, and only in its own thread. */
  const told = async ({ who, name }, times) => {
    const { id } = scene.threads.get(name);
    const found = await scene.arrivals(`Sent message to ${who}.`);
    check(found.length === times && found.every((one) => one === id),
      `${found.length} threads were told that the draft for ${who} was sent and not ${times}, ${found.filter((one) => one === id).length} times the right one.`);
  };
  const shown = (machine, { asks }) => `A draft on ${WHERE[machine]} that ${asks ? 'asks something is in Comms, with one card' : 'asks nothing is in Comms, without a card'}`;

  try {
    for (const machine of BOTH) {
      const [asks, tells, later] = DRAFTS[machine];
      for (const one of [asks, tells]) {
        await report.point(shown(machine, one), async () => {
          const { who, name, body } = one;
          await scene.add(machine, name, [{ say: `I wrote it.\n\n${draft(who, body)}${one.asks ? `\n\n${closing('NEEDS YOU', `Say if this can go to ${who}`, 'it waits')}` : ''}` }],
            { alerts: one.asks ? 1 : 0 });
          const took = await waits(who, [body]);
          await scene.shows(name, one.asks ? 'card' : 'thread');
          if (one.asks) await page.showCard((await scene.cardOf(name)).id, `card-${machine}`);
          return `${took.toFixed(1)} s after the agent was done`;
        });
      }

      await report.point(`Marked as sent, a draft on ${WHERE[machine]} is told to its agent exactly once`, async () => {
        const { who, name } = asks;
        const { id } = scene.threads.get(name);
        rig.script(machine, id, [{ say: `Good.\n\n${closing('DONE')}` }]);
        scene.threads.get(name).shows = null;
        const sent = await page.markSent(who, `confirm-${machine}`);
        const answers = [await again(sent)];
        await rig.settled(machine, id, 1);
        await scene.shows(name, 'thread');
        await waits(who, []);
        answers.push(await again(sent));
        await sleep(2000);
        await told(asks, 1);
        return `The same request sent twice more was not posted again (${answers.join(', ')})`;
      }, { needs: shown(machine, asks) });

      await report.point(`Asked for a change, the agent on ${WHERE[machine]} hears it once, and its new draft takes the place of the old one`, async () => {
        const { who, name, body } = tells;
        const { id } = scene.threads.get(name);
        const [change, better] = ['Say the day too, please.', `${body} Today is Tuesday.`];
        rig.script(machine, id, [{ say: draft(who, better) }]);
        await page.askForChange(who, change, `change-${machine}`);
        await rig.settled(machine, id, 1);
        await waits(who, [better]);
        const found = await scene.arrivals(`Revise the draft for ${who}: ${change}`);
        check(found.length === 1 && found[0] === id, `${found.length} threads got the change, ${found.filter((one) => one === id).length} times the right one.`);
        await scene.shows(name, 'thread');
      }, { needs: shown(machine, tells) });

      await report.point(`What a person writes in T3 after a draft on ${WHERE[machine]} is asked about first`, async () => {
        const { who, name, body } = later;
        const words = 'Please wait with that, I still read it.';
        const id = await scene.add(machine, name, [{ say: draft(who, body) }]);
        await waits(who, [body]);
        await rig.message(machine, id, words, { steps: [{ say: 'I wait.' }] });
        await sleep(1000);
        const first = await confirm(who);
        const { laterActivity } = first.data;
        check(first.status === 409 && laterActivity?.reason === 'user' && laterActivity.excerpt === words,
          `${APP} answered ${first.status}: ${JSON.stringify(laterActivity ?? first.data?.error)}`);
        await told(later, 0);
        const second = await confirm(who, { sendAnyway: laterActivity.messageId });
        check(second.status === 200, `Said yes to, it answered ${second.status}: ${second.data?.error}`);
        await waits(who, []);
        await told(later, 1);
        return 'Said yes to, it went out once';
      }, { needs: shown(machine, tells) });
    }

    const [, tells] = DRAFTS.studio;
    const left = `${tells.body} Today is Tuesday.`;
    const away = 'While the linked machine is away its draft stays, and nothing is sent';
    await report.point(away, async () => {
      await scene.stop('studio');
      let answer;
      try {
        await scene.gone('studio');
        answer = await confirm(tells.who);
        await waits(tells.who, [left], 0);
      } finally {
        await scene.start('studio');
      }
      await scene.online('studio', 90);
      const { status, data } = answer;
      check(status === 503, `${APP} answered ${status}: ${data?.error}`);
      await told(tells, 0);
      await waits(tells.who, [left], 30);
      return data.error;
    }, { needs: shown('studio', tells) });

    await report.point('Turned off in Connections, the linked machine takes its draft along, and turned on it brings it back', async () => {
      const turn = (enabled) => rig.dusk(`/api/environments/${scene.ids.studio}`, { method: 'PATCH', body: { enabled } });
      await turn(false);
      const gone = await waits(tells.who, [], 30);
      await turn(true);
      await scene.online('studio', 60);
      const back = await waits(tells.who, [left], 30);
      return `gone after ${gone.toFixed(1)} s, back after ${back.toFixed(1)} s`;
    }, { needs: shown('studio', tells) });

    await report.point(`Restarted, ${APP} has each draft once`, async () => {
      await scene.stop('dusk');
      await scene.start('dusk');
      await scene.bothConnected();
      for (const machine of BOTH) await waits(DRAFTS[machine][1].who, [`${DRAFTS[machine][1].body} Today is Tuesday.`]);
      await sleep(5000);
      for (const machine of BOTH) await waits(DRAFTS[machine][1].who, [`${DRAFTS[machine][1].body} Today is Tuesday.`], 0);
    }, { needs: BOTH.map((machine) => shown(machine, DRAFTS[machine][1])) });

    if (rig.info.reader) {
      await report.point('When the history reader stops, a draft on this computer stays one, and can still be marked as sent', async () => {
        const { who, name, body } = DRAFTS.laptop[1];
        const now = `${body} Today is Tuesday.`;
        await rig.exec('laptop', ['sh', '-c', 'mv ~/.local/bin/t3-history ~/.local/bin/t3-history-away']);
        // Two looks at the reader, and what it takes until the connection reads in its place.
        await sleep(45_000);
        await waits(who, [now], 0);
        const { status, data } = await confirm(who);
        check(status === 200, `${APP} answered ${status}: ${data?.error}`);
        await waits(who, []);
        await rig.exec('laptop', ['sh', '-c', 'mv ~/.local/bin/t3-history-away ~/.local/bin/t3-history']);
        await sleep(45_000);
        await waits(who, [], 0);
        await scene.shows(name, 'thread');
        await told(DRAFTS.laptop[1], 1);
      }, { needs: shown('laptop', DRAFTS.laptop[1]) });
    }
  } finally {
    await page.close();
  }
}
