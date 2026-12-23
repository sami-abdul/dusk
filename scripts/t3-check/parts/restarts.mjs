/** Threads and cards of both machines through restarts and an absence. */
import { APP } from '../../lib/product.mjs';
import { ROUTES, sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { ROUND, seconds } from '../lib/scene.mjs';
import { Watch } from '../lib/watch.mjs';

export const title = 'Threads and cards stay through restarts';

const NAMES = { dusk: APP, laptop: 'the T3 of its own computer', studio: 'the T3 of the linked machine' };
const ORDERS = [
  ['dusk', 'laptop', 'studio'], ['dusk', 'studio', 'laptop'], ['laptop', 'dusk', 'studio'],
  ['laptop', 'studio', 'dusk'], ['studio', 'dusk', 'laptop'], ['studio', 'laptop', 'dusk'],
];
const PLACES = ['the kitchen', 'the garden', 'the office', 'the cellar', 'the shop', 'the garage', 'the hall', 'the attic', 'the yard', 'the lobby', 'the workshop'];

export async function run({ report, scene }) {
  if (!(await begin({ report, scene }))) return;
  await scene.rig.wantAlerts();
  const places = [...PLACES];
  const asks = [];
  /** An ask on each machine that was made after the restart shows that Dusk listens again. */
  const asksCome = async () => {
    const where = places.shift();
    const times = await Promise.all(['laptop', 'studio'].map(async (machine) => {
      const name = `${machine === 'laptop' ? 'Measure' : 'Paint'} ${where}`;
      asks.push(name);
      return scene.newAsk(machine, name);
    }));
    return `New asks came ${times.map((one) => `${one.toFixed(1)} s`).join(' and ')} after their agents ended`;
  };

  const watch = await new Watch(scene).start({ lists: false });
  const restarts = (name, order) => report.point(name, async () => {
    await Promise.all(order.map((who) => scene.stop(who)));
    // Long enough for Dusk to see that T3 is gone.
    await sleep(3000);
    const from = Date.now();
    for (const who of order) await scene.start(who);
    const up = seconds(from);
    await Promise.all(['laptop', 'studio'].map((machine) => scene.online(machine, 45)));
    await scene.complete();
    const all = seconds(from) - up;
    const saw = await asksCome();
    watch.nothingWentAway();
    return `All ran again after ${up.toFixed(1)} s, and everything was there ${all.toFixed(1)} s later. ${saw}`;
  });
  for (const who of ['dusk', 'laptop', 'studio']) await restarts(`They stay when ${NAMES[who]} restarts`, [who]);
  for (const order of ORDERS) await restarts(`They are back when all stopped and start again: first ${order.map((who) => NAMES[who]).join(', then ')}`, order);

  await report.point('They stay while the linked machine is away', async () => {
    await scene.only('studio', []);
    const took = await scene.gone('studio');
    await sleep(5000);
    watch.nothingWentAway();
    return `${APP} saw it after ${took.toFixed(1)} s`;
  });
  await report.point('A machine that was away brings what it did meanwhile', async () => {
    asks.push('Water the plants');
    await scene.ask('studio', 'Water the plants');
    await scene.only('studio', ROUTES);
    const took = await scene.shows('Water the plants', 'card', 60);
    await scene.complete();
    watch.nothingWentAway();
    return `the ask made while it was away came ${took.toFixed(1)} s after the machine was back`;
  });
  await report.point('Every ask alerted once through all of this', async () => {
    await scene.alerted(undefined, { more: ROUND });
    watch.nothingWentAway();
    return `${asks.length} new asks, ${scene.rig.alerts().length} alerts`;
  });
  await watch.end();
}
