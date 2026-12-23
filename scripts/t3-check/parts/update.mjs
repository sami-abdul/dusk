/** An update keeps what was there, and alerts for nothing old. */
import { APP } from '../../lib/product.mjs';
import { Skip, check } from '../../mac-check/lib/report.mjs';
import { label, sleep } from '../../t3-rig/lib/rig.mjs';
import { ROUND, seconds } from '../lib/scene.mjs';

export const title = `An update of ${APP}`;

/** The version whose data is updated: main of 23 December 2026, from before threads and cards of linked machines were kept. */
export const before = '01e999566c4a22775159195d0416ef1dd4878dea';

export async function run({ report, rig, scene, dusk }) {
  const closed = { 'Sign the lease': 'done', 'Book the train': 'snoozed' };
  const told = [];
  const runs = 'The version of 23 December runs with both machines and alerts for their asks';
  await report.point(runs, async () => {
    await scene.bothConnected();
    await rig.wantAlerts();
    for (const name of Object.keys(closed)) await scene.ask('laptop', name);
    // Its cards are looked at all the while, since an alert names its card and not its thread.
    for (const from = Date.now(); seconds(from) < ROUND; await sleep(1000)) await scene.look().catch(() => undefined);
    for (const [name, one] of scene.threads) {
      one.alerts = scene.alertsOf(name).length ? 1 : null;
      if (one.alerts) told.push(name);
    }
    for (const machine of rig.machines) {
      check(told.some((name) => scene.threads.get(name).machine === machine), `It alerted for no ask on ${label(machine)}, so the rest would show nothing.`);
    }
    return `It alerted for ${told.length} asks`;
  });
  const closes = 'There a person marks one card as done and snoozes another';
  await report.point(closes, async () => {
    for (const [name, status] of Object.entries(closed)) {
      await scene.put(name, status).catch((error) => {
        throw error.status === 404 ? new Skip('That version could not do this to a card that T3 sent it over a connection.') : error;
      });
    }
  }, { needs: runs });
  // They have a point of their own.
  for (const name of Object.keys(closed)) if (scene.threads.has(name)) scene.threads.get(name).shows = null;

  await report.point(`After the update ${APP} shows every thread and card of both machines`, async () => {
    await scene.stop('dusk');
    await rig.installDusk(dusk);
    await scene.start('dusk');
    // As when its page opens in the browser again. Until then a version may send no alert at all.
    await rig.wantAlerts();
    await scene.bothConnected();
    return scene.everything();
  }, { needs: runs });
  await report.point('No ask that alerted before the update alerts again, also after one more restart', async () => {
    await sleep(ROUND * 1000);
    await scene.stop('dusk');
    await scene.start('dusk');
    await scene.bothConnected();
    await sleep(ROUND * 1000);
    await scene.look();
    const faults = scene.alertFaults();
    check(!faults.length, faults.join('\n'));
    return `${told.length} had alerted before it. ${rig.alerts().length - told.length} others alerted since then, each once`;
  }, { needs: runs });
  await report.point('The card marked as done and the snoozed one stay away after the update', async () => {
    for (const name of Object.keys(closed)) await scene.shows(name, 'thread', 5);
  }, { needs: closes });
  await report.point('A new ask on each machine alerts once', async () => {
    const names = ['Clean the windows', 'Wash the van'];
    await Promise.all([scene.newAsk('laptop', names[0]), scene.newAsk('studio', names[1])]);
    const took = await scene.alerted(names, { more: ROUND });
    return `${took.toFixed(1)} s after their cards came`;
  }, { needs: runs });
}
