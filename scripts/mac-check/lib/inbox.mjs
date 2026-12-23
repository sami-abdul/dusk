/** What Dusk says about its machines, threads and cards, as its own page gets it. */
import { api } from './dusk.mjs';
import { sleep } from './terminal.mjs';

/** Picks this Mac among the machines. */
export const thisMac = (one) => one.thisDevice;

/** The first machine `which` picks, or null. */
export async function machine(which) {
  return (await api('/api/environments')).environments.find(which) ?? null;
}

/** Waits until a machine shows the wanted state. Returns the seconds, or throws with what it shows. */
export async function machineIs(which, wanted, seconds = 60) {
  const from = Date.now();
  let now;
  while (Date.now() - from < seconds * 1000) {
    now = await machine(which).catch(() => null);
    if (now?.status === wanted) return (Date.now() - from) / 1000;
    await sleep(250);
  }
  throw new Error(`After ${seconds} s the machine is ${JSON.stringify(now && { status: now.status, routes: now.routes })}, not ${wanted}.`);
}

export async function cards() {
  return (await api('/api/snapshot')).cards ?? [];
}

/** The card of a thread, or null when none came in time. */
export async function cardOf(threadId, seconds = 30) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    const card = (await cards()).find((one) => JSON.stringify(one).includes(threadId));
    if (card) return card;
    await sleep(300);
  }
  return null;
}

/** Which of these threads Dusk lists now, and which have a card. Both by the names the check gave them. */
export async function holds(threads) {
  const { workstreams = [], cards: all = [] } = await api('/api/snapshot');
  const names = (list) => Object.keys(threads).filter((name) => list.some((one) => one.threadId?.includes(threads[name])));
  return { listed: names(workstreams), carded: names(all) };
}
