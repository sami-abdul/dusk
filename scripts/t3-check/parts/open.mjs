/** "Open in T3" on a card shows its thread, for a person who uses T3 in the browser and has no app of it. */
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';
import { seconds } from '../lib/scene.mjs';

export const title = 'A card opens its thread in T3';

const T3 = 'http://127.0.0.1:3773';
const BUTTON = 'Open in T3';
const CARDS = {
  laptop: { name: 'Choose the lamp', of: 'this computer', words: 'I found three lamps for the hall.' },
  studio: { name: 'Choose the chair', of: 'the linked machine', words: 'I found two chairs for the desk.' },
};
const says = (words) => `document.body.innerText.includes(${JSON.stringify(words)})`;

export async function run({ report, rig, scene, out }) {
  if (!(await begin({ report, scene }))) return;
  // The browser of a person at Laptop: T3 has the address it has there. Nothing outside this rig has one.
  const page = await Page.open(rig.duskUrl, out, [
    `--host-resolver-rules=MAP 127.0.0.1:3773 127.0.0.1:${rig.port('laptop')}, MAP 127.0.0.1 127.0.0.1, MAP * ~NOTFOUND`,
  ]);
  const { cdp, navigate } = page.browser;
  try {
    const signedIn = 'A person signs in to T3 in the browser';
    await report.point(signedIn, async () => {
      const { credential } = await rig.code('laptop', { label: 'Browser' });
      await navigate(`${T3}/pair#token=${credential}`);
      await cdp.waitFor(`location.origin === '${T3}' && location.pathname !== '/pair' && document.body.innerText.trim()`, "T3's own page", 45_000);
      await page.picture('open-t3');
    });

    for (const [machine, { name, of, words }] of Object.entries(CARDS)) {
      await report.point(`A card of ${of} opens its thread on T3's own page, in a new tab`, async () => {
        await scene.add(machine, name, [{ say: `${words}\n\n${closing('NEEDS YOU', 'Pick one of them', 'the first one')}` }]);
        await scene.shows(name, 'card');
        const card = await scene.cardOf(name);
        await page.card(card.id);
        await page.picture(`open-${machine}-card`);
        const tab = await page.follow(BUTTON);
        try {
          await tab.waitFor(says(words), `the thread "${name}"`, 45_000);
          const at = await tab.evalJs('location.href');
          check(at.startsWith(`${T3}/`) && at.endsWith(`/${scene.threads.get(name).id}`), `The tab is at ${at}.`);
          await tab.screenshot(`${out}/open-${machine}-thread.png`);
          check(await cdp.evalJs(`location.origin === '${rig.duskUrl}' && ${says(name)}`), 'The tab with the card did not stay as it was.');
          return at.replace(/[0-9a-f-]{36}/g, '<id>');
        } finally {
          await tab.send('Page.close').catch(() => undefined);
          tab.close();
        }
      }, { needs: signedIn });
    }

    await report.point('While T3 is closed, a card says where its thread is, and the button is back with T3', async () => {
      const { name } = CARDS.laptop;
      await page.card((await scene.cardOf(name)).id);
      check(await page.link(BUTTON), 'There is no button before T3 is closed.');
      await scene.stop('laptop');
      const from = Date.now();
      try {
        await cdp.waitFor(says('In T3 on this computer'), 'where the thread is', 120_000);
        check(!(await page.link(BUTTON)), 'The button is still there.');
        await page.picture('open-closed');
      } finally {
        await scene.start('laptop');
      }
      const took = seconds(from);
      for (const until = Date.now() + 60_000; !(await page.link(BUTTON)); await sleep(500)) {
        check(Date.now() < until, 'The button did not come back.');
      }
      return `after ${took.toFixed(0)} s`;
    }, { needs: signedIn });
  } finally {
    await page.close();
  }
}
