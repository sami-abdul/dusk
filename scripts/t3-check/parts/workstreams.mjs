/** What the person works on, found on both machines, and one of the linked machine that they dismiss. */
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { ROUTES, sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { seconds } from '../lib/scene.mjs';

export const title = `${APP} finds the person's work, and leaves out what they dismissed`;

const MAP = 'Draw the delivery map';
const ABOUT = 'The map that our drivers use.\nNew stops come from the shop.';
const done = (text) => ({ say: `${text}\n\n${closing('DONE')}` });

export async function run({ report, rig, scene }) {
  if (!(await begin({ report, scene }))) return;
  const list = () => rig.dusk('/api/workstreams', { ms: 5000 });
  const change = (id, body) => rig.dusk(`/api/workstreams/${id}`, { method: 'PATCH', body });
  /** The workstreams with a repository of the made-up owner. */
  const having = ({ workstreams }, repository) => workstreams.filter(({ places }) => places.some(({ name }) => name === `example-northwind/${repository}`));
  /** Asks for the list until it is as it has to be. Returns that list and the seconds. */
  const until = async (isRight, wanted, within = 60) => {
    const from = Date.now();
    let now;
    do {
      now = await list().catch(() => now);
      if (now && isRight(now)) return { ...now, took: seconds(from) };
      await sleep(300);
    } while (seconds(from) < within);
    throw new Error(`After ${within} s ${wanted}. ${APP} shows ${JSON.stringify(now?.workstreams.map(({ name, places, counts }) => [name, places.map((one) => one.name), counts]))}, `
      + `dismissed ${JSON.stringify(now?.dismissed)}, and says ${JSON.stringify(now?.finding)}`);
  };
  /** Presses "Find again" and waits for the end of that look. */
  const again = async () => {
    const { finding } = await rig.dusk('/api/workstreams/find', { method: 'POST' });
    return until((now) => now.finding.state === 'done' && now.finding.foundAt !== finding.foundAt, 'the look at the work has no end');
  };

  const found = 'The work of both machines is found by itself';
  let own;
  await report.point(found, async () => {
    await scene.add('studio', MAP, [done('The map shows every street.')], { project: 'Delivery map' });
    const now = await until((all) => having(all, 'website').length && having(all, 'delivery-map').length, 'not everything is found');
    [own] = having(now, 'delivery-map');
    return `${now.workstreams.map(({ name }) => name).join(', ')}, ${now.took.toFixed(1)} s after the newest of it was made`;
  });
  await report.point('A repository that both machines have is one workstream', async () => {
    await scene.add('studio', 'Print the loyalty cards', [done('200 cards are printed.')], { project: 'Loyalty cards' });
    const [one] = having(await until((all) => having(all, 'loyalty-cards').length, 'it is not found'), 'loyalty-cards');
    await scene.add('laptop', 'Count the loyalty cards', [done('I counted 200 cards.')], { project: 'Loyalty cards' });
    const now = await until((all) => having(all, 'loyalty-cards').some(({ counts }) => counts.threads === 2), 'the thread of the other machine is not in it');
    const all = having(now, 'loyalty-cards');
    check(all.length === 1 && all[0].id === one.id, `It was ${one.id}, and now there are ${JSON.stringify(all)}`);
    return `"${one.name}" had the second thread after ${now.took.toFixed(1)} s`;
  }, { needs: found });

  /** The one that is dismissed must be nowhere in the list, and stand among those that can be brought back. */
  const staysAway = ({ workstreams, dismissed }) => {
    const back = [...having({ workstreams }, 'delivery-map'), ...workstreams.filter(({ id }) => id === own.id)];
    check(!back.length, `It is in the list: ${JSON.stringify(back)}`);
    check(dismissed.some(({ id, name, why }) => id === own.id && name === 'Map for the drivers' && why === 'out_of_date'), `Those that were dismissed are ${JSON.stringify(dismissed)}`);
  };
  const dismissed = 'One of the linked machine leaves the list when it is dismissed as out of date';
  await report.point(dismissed, async () => {
    await change(own.id, { name: 'Map for the drivers' });
    await change(own.id, { context: ABOUT, contextWas: null });
    staysAway(await rig.dusk(`/api/workstreams/${own.id}/dismiss`, { method: 'POST', body: { why: 'out_of_date' } }));
    staysAway(await again());
  }, { needs: found });
  await report.point('It stays away when an agent works there, and what that agent asks comes all the same', async () => {
    const { id } = scene.threads.get(MAP);
    scene.threads.get(MAP).alerts = 1;
    await rig.say('studio', id, `The new stops are on the map.\n\n${closing('NEEDS YOU', 'Say if the map can go to the drivers', 'it waits')}`);
    const took = await scene.shows(MAP, 'card');
    staysAway(await again());
    return `the card came after ${took.toFixed(1)} s`;
  }, { needs: dismissed });
  await report.point(`It stays away after ${APP} starts again without that machine, and once that one is back`, async () => {
    await scene.only('studio', []);
    await scene.stop('dusk');
    await scene.start('dusk');
    staysAway(await list());
    await scene.online('laptop', 45);
    const alone = await again();
    staysAway(alone);
    check(having(alone, 'data-pipeline').length, `The other work of the machine that is away is gone: ${JSON.stringify(alone.workstreams.map(({ name }) => name))}`);
    await scene.only('studio', ROUTES);
    await scene.online('studio', 60);
    staysAway(await again());
    return `meanwhile ${APP} said that ${alone.finding.missing.join(' and ') || 'no machine'} was missing`;
  }, { needs: dismissed });
  await report.point('It comes back by itself when the person writes in its thread on that machine', async () => {
    const wrote = Date.now();
    await rig.message('studio', scene.threads.get(MAP).id, 'Yes, send it to the drivers.', { steps: [done('The drivers have the map.')] });
    const now = await until(({ workstreams }) => workstreams.some(({ id }) => id === own.id), 'it is not back');
    const [row, ...more] = having(now, 'delivery-map');
    check(row?.id === own.id && !more.length, `The workstreams with its repository are ${JSON.stringify([row, ...more])}`);
    check(row.name === 'Map for the drivers' && row.context === ABOUT, `It lost what the person called it or wrote about it: ${JSON.stringify(row)}`);
    check(Date.parse(row.backSince) >= wrote - 1000, `It says that it is back since ${row.backSince}`);
    check(!now.dismissed.some(({ id }) => id === own.id), 'It still stands among those that were dismissed.');
    await scene.shows(MAP, 'thread');
    return `${now.took.toFixed(1)} s after the answer`;
  }, { needs: dismissed });
}
