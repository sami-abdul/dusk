/** What a card leaves out is found in the whole thread, on both machines. */
import fs from 'node:fs';
import path from 'node:path';
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { label, sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';
import { seconds } from '../lib/scene.mjs';

export const title = 'What a card leaves out is found 3,000 messages earlier';

const BETWEEN = 3_000;
const nothing = { about: '', part: '', guesses: [1], answers: [], words: false, default: [], needed: [], urgency: 'normal' };

export async function run({ report, rig, scene, out }) {
  if (!(await begin({ report, scene }))) return;
  const provider = await rig.plan('laptop', 'Export plan', { used: 10, week: 20 });
  const { plans } = await rig.dusk('/api/automation/plans?fresh=1');
  const plan = plans.candidates.find((one) => one.providerInstanceId === provider);
  // The cards that are there already ask the plan too. Without an answer to those it counts as one that gives none.
  rig.script('laptop', null, [{ say: JSON.stringify({ guesses: [], items: [], finished: [], next: [], title: 'Another matter' }) }], '"conversation" is what was written', true);
  for (const [machine, who, first, second] of [['laptop', 'Kim', 'WEB-63', 'WEB-64'], ['studio', 'Lena', 'APP-12', 'APP-13']]) {
    const distance = machine === 'laptop' ? BETWEEN : 900;
    for (const old of [false, true]) {
      await report.point(`A text shown ${old ? distance.toLocaleString('en-US') + ' messages ago' : 'just now'} on ${label(machine)}`, async () => {
        check(plan, 'The test plan is missing.');
        await rig.dusk('/api/automation/settings', { method: 'PATCH', body: { enabled: true, provider, model: plan.recommendedModel, profile: plans.profile, discovery: true } });
        const to = machine === 'laptop' ? (old ? 'Lee' : 'Jo') : (old ? 'Sam' : 'Pat');
        const draft = `Hello ${to}, can you bring the blue lanterns on Friday?`;
        const ask = `Send ${to} the lantern question above`;
        const name = `Lanterns for ${to}`;
        const look = `the text to send for ${to}`;
        const answer = (prompt, data) => rig.script('laptop', null, [{ say: JSON.stringify(data) }], prompt);
        const line = `@line Hello ${to}`;
        const question = { say: `I have the draft.\n\n${closing('NEEDS YOU', ask, 'it waits')}` };
        answer(`"guess":1,"ask":"${ask}`, {
          guesses: [{ guess: 1, is: 'waits', line: 0 }], finished: [], next: [], title: name,
          items: [{ ...nothing, kind: 'do', ask, lines: [`@line ${ask}`], brings: [{ what: 'message', lines: old ? [] : [line], link: 0, to, via: '' }] }],
        });
        if (old) {
          const step = `"needs":{"what":"${look}"`;
          answer(step, { look: [{ find: '', in: '', open: [`@n Hello ${to}`] }], found: [], finished: false, state: 'looking' });
          answer(step, { look: [], found: [{ first: line, last: line }], finished: true, state: 'found' });
        }
        const id = await scene.add(machine, name, [{ show: draft }, old ? { say: 'I begin.' } : question], { alerts: 1 });
        if (old) {
          for (const turn of [0, 1, 2]) {
            const steps = Array.from({ length: distance / 3 }, (_, i) => ({ say: `I checked shelf ${turn * distance / 3 + i}.` }));
            await rig.message(machine, id, `Go on with part ${turn + 1}.`, { steps, wait: false });
            await rig.settled(machine, id, turn + 1, 240);
          }
          await rig.message(machine, id, 'What is left?', { steps: [question] });
        }
        await scene.shows(name, 'card');
        const start = Date.now();
        let brought;
        do {
          await sleep(300);
          brought = (await scene.cardOf(name)).items[0]?.reading?.brings?.[0];
        } while (!brought && seconds(start) < 90);
        const log = fs.readFileSync(path.join(rig.agentDir('laptop'), 'agent.log'), 'utf8').split('\n');
        const runs = (what) => log.filter((row) => row.includes(`plan read ${what}`)).length;
        const counts = `${runs(ask)} readings, ${runs(look)} looks`;
        check(brought?.text === draft && brought.messageId === null, `${counts}, the card brings ${JSON.stringify(brought)}`);
        check(old ? runs(look) >= 2 : runs(ask) === 1 && !runs(look), counts);
        return counts;
      });
    }
    await report.point(`${title}, on ${label(machine)}`, async () => {
      check(plan, `The test plan is missing. ${JSON.stringify(plans.leftOut)}`);
      const name = `Prepare the launch with ${who}`;
      const order = `Ask ${who} what runs in production and on which terms.\nAsk ${who} to confirm today that the door needs a key.`;
      const filed = `I filed both as ${first} and ${second}.`;
      const ask = `Tomorrow, send ${who} the ${first} and ${second} questions`;
      const id = await scene.add(machine, name, [{ say: 'I begin.' }], { alerts: 1 });
      await rig.message(machine, id, order, { steps: [{ say: filed }] });
      // Every other message names the person, as in a real thread, so the name alone leads nowhere.
      for (const turn of [0, 1, 2]) {
        const steps = Array.from({ length: BETWEEN / 3 }, (_, i) => ({ say: i % 2 ? `Step ${turn * 1000 + i} of the launch is done.` : `${who} has seen step ${turn * 1000 + i}.` }));
        await rig.message(machine, id, `Go on with part ${turn + 1}.`, { steps, wait: false });
        await rig.settled(machine, id, turn + 2, 240);
      }
      // The reading says that the text is missing. The look opens the answer to the order, and gets the order with it.
      const answer = (prompt, data) => rig.script('laptop', null, [{ say: JSON.stringify(data) }], prompt);
      answer(`"guess":1,"ask":"${ask}`, {
        guesses: [{ guess: 1, is: 'waits', line: 0 }], finished: [], next: [], title: `The launch with ${who}`,
        items: [{ ...nothing, kind: 'do', ask: `Send ${who} the questions from ${first} and ${second}.`, lines: [`@line ${ask}`], brings: [{ what: 'message', lines: [], link: 0, to: who, via: '' }] }],
      });
      const step = `"needs":{"what":"the text to send for ${who}"`;
      answer(step, { look: [{ find: '', in: '', open: [`@n ${filed}`] }], found: [], finished: false, state: 'looking' });
      answer(step, { look: [], found: [{ first: `@line Ask ${who} what`, last: `@line Ask ${who} to confirm` }], finished: false, state: 'found' });
      await rig.dusk('/api/automation/settings', { method: 'PATCH', body: { enabled: true, provider, model: plan.recommendedModel, profile: plans.profile, discovery: true } });
      await rig.message(machine, id, 'Thanks, go on.', { steps: [{ say: `All is ready.\n\n${closing('NEEDS YOU', ask, 'it waits')}` }] });
      const from = Date.now();
      await scene.shows(name, 'card');
      let card;
      let reading;
      while (!reading?.brings?.length && seconds(from) < 90) {
        await sleep(300);
        card = await scene.cardOf(name);
        reading = card.items[0]?.reading;
      }
      const took = seconds(from);
      const brought = reading?.brings?.[0];
      check(brought, `After 90 s the card brings nothing. It is ${JSON.stringify(card).slice(0, 3_000)}`);
      check(brought.text === order && brought.isNotes && brought.to === who, `The card brings ${JSON.stringify(brought)}`);
      const page = await Page.open(rig.duskUrl, out);
      try {
        await page.card(card.id);
        await page.picture(`looks-${machine}`);
      } finally {
        await page.close();
      }
      return `The card had the order ${took.toFixed(1)} s after the agent asked.`;
    });
  }
}
