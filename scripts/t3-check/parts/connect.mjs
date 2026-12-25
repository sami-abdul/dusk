/** Dusk finds T3, and the machine T3 is linked to, and connects over whichever route there is. */
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { ROUTES, sleep } from '../../t3-rig/lib/rig.mjs';
import { seconds } from '../lib/scene.mjs';

export const title = `${APP} finds T3 and connects`;

const NAMES = { lan: 'the home network', tailscale: 'Tailscale', connect: 'T3 Connect' };
/** Long enough for Dusk to try an address that nobody answers at, and then the next one. */
const PRESS = 45;

export async function run({ report, rig, scene }) {
  const paired = `${APP} finds the T3 of its own computer and pairs with it by itself`;
  await report.point(paired, async () => {
    await scene.finishSetup();
    return `connected ${(await scene.online('laptop')).toFixed(1)} s after setup ended`;
  });
  await report.point(`${APP} shows every thread and card of its own computer`, () => scene.everything(['laptop']), { needs: paired });

  await report.point(`${APP} finds the machine this T3 is linked to`, async () => {
    // It says so while it still looks, and its page asks again until then.
    const from = Date.now();
    let map = await rig.dusk('/api/environments/setup-map');
    while (map.looking && seconds(from) < PRESS) {
      await sleep(500);
      map = await rig.dusk('/api/environments/setup-map');
    }
    check(JSON.stringify(map).includes(scene.ids.studio), `After ${seconds(from).toFixed(1)} s it lists ${JSON.stringify(map).slice(0, 1000)}`);
  });

  /** The route Dusk uses now, by the rig's name for it. */
  const inUse = async () => (await scene.machine('studio')).activeRoute?.replace('t3_connect', 'connect');
  /** Presses Connect once and waits until the machine and all it has are there. */
  const connects = async () => {
    const pressed = await scene.connect('studio');
    await scene.online('studio', PRESS);
    const took = seconds(pressed);
    const all = await scene.complete();
    return `over ${NAMES[await inUse()]} ${took.toFixed(1)} s after the press, and its threads and cards were there ${all.toFixed(1)} s later`;
  };
  /** A point that begins without the linked machine, whatever the one before left. */
  const anew = (name, routes, work) => report.point(name, async () => {
    if (await scene.machine('studio')) await scene.forget('studio');
    await scene.only('studio', routes());
    const t3 = await scene.t3Reaches('studio');
    return `${await work()}. T3 itself had needed ${t3.toFixed(1)} s to reach it`;
  });
  let first;

  const connected = 'The linked machine connects while every route is there';
  await anew(connected, () => ROUTES, async () => {
    await scene.connect('studio');
    await scene.online('studio', PRESS);
    first = await inUse();
    return `over ${NAMES[first]}`;
  });
  await report.point(`${APP} shows every thread and card of the linked machine`, () => scene.everything(['studio']), { needs: connected });
  for (const route of ROUTES) await anew(`It connects over ${NAMES[route]} alone`, () => [route], connects);
  await anew('It connects when the route it would take first is cut', () => ROUTES.filter((route) => route !== first), async () => {
    check(first, 'Which route it takes first is not known.');
    return `Without ${NAMES[first]} it connected ${await connects()}`;
  });
  await anew('It stays connected when the route in use is cut', () => ROUTES, async () => {
    await connects();
    const before = await inUse();
    await rig.cut('studio', before);
    const took = await scene.newAsk('studio', 'Pick a day for the move', 60);
    const now = await inUse();
    check(now !== before, `${APP} still names ${NAMES[before]}, which is cut.`);
    await scene.complete();
    return `${NAMES[before]} was cut, and a new ask came over ${NAMES[now]} ${took.toFixed(1)} s after the agent ended its turn`;
  });
  await scene.only('studio', ROUTES);
}
