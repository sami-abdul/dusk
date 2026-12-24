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

/** The people that one very long message has a draft for each. */
const LONG = { laptop: ['Ada Brook', 'Finn Harlow', 'Ida Moss'], studio: ['Nils Varga', 'Ruth Calder', 'Owen Pike'] };
/** Three of these are far more than Dusk keeps of one message. */
const wholeList = (who) => `Hi ${who.split(' ')[0]}, here is the whole list.\n\n${Array.from({ length: 650 }, (_, i) => `${i + 1}. Chapter ${i + 1}, read for ${who}`).join('\n')}`;
/** A look at a thread brings its newest 75 steps, so a message before all of these is not among them. */
const WORK = Array.from({ length: 80 }, (_, i) => ({ command: `node check.mjs ${i + 1}`, output: 'fine' }));
/** Somebody the agent writes to twice. The person goes back in T3 to before the first draft. */
const BACK = { laptop: 'Emil Strand', studio: 'Vera Lund' };
const short = (text) => (text.length > 400 ? `${text.slice(0, 200)} ... ${text.slice(-200)} (${text.length} characters)` : text);

export async function run({ report, rig, scene, out }) {
  if (!(await begin({ report, scene }))) return;
  const page = await Page.open(rig.duskUrl, out);
  /** What waits for somebody until the end, by person. */
  const standing = new Map();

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
    throw new Error(`After ${within} s ${now.length} drafts for ${who} wait and not ${bodies.length}: ${JSON.stringify(now.map(short))}`);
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
        standing.set(who, better);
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

      await report.point(`The drafts of a very long message on ${WHERE[machine]} each have their own words, and stay when the agent works on`, async () => {
        const name = `Send the list to ${LONG[machine].join(', ')}`;
        await scene.add(machine, name, [{ say: LONG[machine].map((who) => draft(who, wholeList(who))).join('\n\n') }, ...WORK, { say: 'All three can go out.' }]);
        for (const who of LONG[machine]) await waits(who, [wholeList(who)]);
        await scene.shows(name, 'thread');
        for (const who of LONG[machine]) standing.set(who, wholeList(who));
      });

      await report.point(`A draft on ${WHERE[machine]} that a person goes back over in T3 cannot be marked as sent, and the next one takes its place`, async () => {
        const who = BACK[machine];
        const name = `Write to ${who}`;
        const [first, second] = ['Hi, do you have a minute today?', 'Hi, are you free on Friday?'];
        const id = await scene.add(machine, name, [{ say: 'I have two ideas for it.' }]);
        await rig.message(machine, id, 'Take the first one.', { steps: [{ say: draft(who, first) }] });
        await waits(who, [first]);
        await rig.goBack(machine, id);
        const { status, data } = await confirm(who);
        check(status >= 400 && status < 500, `${APP} answered ${status}.`);
        await rig.message(machine, id, 'Take the second one.', { steps: [{ say: draft(who, second) }] });
        await waits(who, [second]);
        await told({ who, name }, 0);
        return data.error;
      });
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
      for (const [who, body] of standing) await waits(who, [body], 0);
      await scene.stop('dusk');
      await scene.start('dusk');
      await scene.bothConnected();
      for (const [who, body] of standing) await waits(who, [body]);
      await sleep(5000);
      for (const [who, body] of standing) await waits(who, [body], 0);
      return `${standing.size} drafts`;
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
