/** One rig, the threads made in it, and what Dusk has to show of each. */
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { CONTENT, addContent, closing } from '../../t3-rig/lib/content.mjs';
import { ROUTES, label, sleep } from '../../t3-rig/lib/rig.mjs';

/** Whether a card or a thread of Dusk's belongs to T3's thread `id`. */
const of = (id) => (one) => one.threadId === id || [one.threadId, one.threadLink].some((name) => name?.endsWith(`/${id}`));
const times = (count) => (count === 0 ? 'is not there' : count === 1 ? 'is there' : `is there ${count} times`);
const list = (faults) => `${faults.slice(0, 12).join('\n')}${faults.length > 12 ? `\nand ${faults.length - 12} more` : ''}`;
/**
 * Dusk looks for alerts that are due twice a minute, the first time half a minute after its start, and
 * the look takes it a moment. After this many seconds it has looked once more.
 */
export const ROUND = 35;
export const seconds = (from) => (Date.now() - from) / 1000;

export class Scene {
  constructor(rig) {
    this.rig = rig;
    /**
     * By title: the machine, T3's ID, how many times the thread has to alert, null for at most once,
     * and what Dusk has to show: its `card`, the `thread` without one, or `nothing`. While that
     * changes, `shows` is null.
     */
    this.threads = new Map();
    /** T3's ID of each machine. */
    this.ids = {};
    /** T3's thread of every card Dusk ever showed here. */
    this.cards = new Map();
    /** False while Dusk is stopped on purpose. */
    this.running = true;
    this.starts = 0;
  }

  /* ---------- Machines ---------- */

  async meet() {
    for (const machine of this.rig.machines) this.ids[machine] = (await this.rig.identity(machine)).environmentId;
  }

  /** A machine as Dusk's page gets it, or undefined when Dusk does not have it. */
  async machine(name) {
    return (await this.rig.dusk('/api/environments', { ms: 5000 })).environments.find((one) => one.id === this.ids[name]);
  }

  /** Waits until Dusk shows a machine as connected. Returns the seconds. */
  async online(name, within = 30) {
    const from = Date.now();
    let now;
    do {
      now = await this.machine(name).catch(() => null);
      if (now?.status === 'online') return seconds(from);
      await sleep(200);
    } while (seconds(from) < within);
    const saw = !now ? 'does not have it' : `shows it as "${now.status}" over ${now.activeRoute ?? 'no route'}`;
    throw new Error(`After ${within} s ${label(name)} is not connected. ${APP} ${saw}.`);
  }

  /** Waits until Dusk no longer shows a machine as connected. Returns the seconds. */
  async gone(name, within = 90) {
    const from = Date.now();
    while (seconds(from) < within) {
      if ((await this.machine(name))?.status !== 'online') return seconds(from);
      await sleep(200);
    }
    throw new Error(`After ${within} s ${APP} still shows ${label(name)} as connected.`);
  }

  /** Ends setup as a person does who takes everything as it is, but for alerts at any hour. */
  async finishSetup() {
    const { state } = await this.rig.dusk('/api/onboarding/state');
    const { applied, applyError } = await this.rig.dusk('/api/onboarding/complete', {
      method: 'POST', body: { expectedVersion: state.version, preferences: { quietHours: { enabled: false } } },
    });
    check(applied !== false, `Setup ended with: ${applyError}`);
  }

  /** Both machines connected, as after setup, whatever was done before. */
  async bothConnected() {
    const { state } = await this.rig.dusk('/api/onboarding/state');
    if (state.status !== 'completed') await this.finishSetup();
    await this.online('laptop', 60);
    if (!(await this.machine('studio'))) await this.connect('studio');
    await this.online('studio', 60);
  }

  /** Presses Connect for a machine. */
  connect(name) {
    return this.rig.connectLinked(this.ids[name]);
  }

  /** Takes a machine out of Dusk. */
  async forget(name) {
    await this.rig.dusk(`/api/environments/${this.ids[name]}`, { method: 'DELETE' });
  }

  /** Leaves a machine these routes and no others. */
  async only(name, routes) {
    for (const route of ROUTES) await (routes.includes(route) ? this.rig.restore(name, route) : this.rig.cut(name, route));
  }

  /**
   * Waits until the T3 of Laptop reaches a machine it is linked to over the routes left. That is T3's
   * own search and takes it a while, and until then it gives nobody a pairing code. Returns the seconds.
   */
  async t3Reaches(name, within = 60) {
    const client = await this.rig.client('laptop');
    const from = Date.now();
    let said;
    do {
      said = await client.call('peerLinks.pairClient', { environmentId: this.ids[name] });
      if (said.type === 'credential') return seconds(from);
      await sleep(300);
    } while (seconds(from) < within);
    throw new Error(`After ${within} s T3 itself does not reach ${label(name)}: ${said.reason}`);
  }

  /** Stops Dusk, or T3 on a machine. */
  async stop(who) {
    if (who !== 'dusk') {
      for (const one of this.requests(who)) one.shows = null;
      return this.rig.stopT3(who);
    }
    this.running = false;
    return this.rig.stopDusk();
  }

  async start(who) {
    if (who !== 'dusk') {
      await this.rig.startT3(who);
      const client = await this.rig.client(who);
      for (const one of this.requests(who)) {
        const waits = (await client.thread(one.id)).runtimeRequests.some(({ status }) => status === 'pending');
        // An agent's own thread shows only while T3 waits for a person there.
        one.shows = waits ? 'card' : one.by === 'agent' ? 'nothing' : 'thread';
      }
      return;
    }
    await this.rig.startDusk();
    this.starts++;
    this.running = true;
  }

  /* ---------- Threads ---------- */

  /** The rig's own threads, one of every state. */
  async fill() {
    const made = await addContent(this.rig);
    for (const { key, by, machine, title, shows, steps } of CONTENT) {
      const request = steps.some((step) => step.ask || step.approve);
      if (made[key]) this.threads.set(title, { machine, by, id: made[key], shows, alerts: null, request });
    }
  }

  /**
   * The threads of a machine that wait in the middle of a turn, for a question or an approval. When T3
   * stops it takes back an approval, as its agent is gone, and keeps a question. T3 itself says which.
   */
  requests(machine) {
    return [...this.threads.values()].filter((one) => one.machine === machine && one.request);
  }

  /** Starts a thread whose agent does `steps`. What Dusk has to show of it is not said yet. */
  async add(machine, title, steps, { alerts = 0, by, project = 'Docs', wait = true } = {}) {
    // The first one would be forgotten, and its alert would belong to nobody.
    if (this.threads.has(title)) throw new Error(`The check gave the name "${title}" to two threads.`);
    const id = await this.rig.thread(machine, { by, title, project, steps, wait });
    this.threads.set(title, { machine, by, id, shows: null, alerts });
    return id;
  }

  /** A thread that ends with an ask, and so alerts once. */
  ask(machine, title) {
    return this.add(machine, title, [{ say: `That is ready.\n\n${closing('NEEDS YOU', `Say yes to "${title}"`, 'it waits')}` }], { alerts: 1 });
  }

  /** Waits until Dusk shows a thread as `wanted`, and holds it to that from then on. Returns the seconds. */
  async shows(title, wanted, within = 30) {
    const one = this.threads.get(title);
    one.shows = null;
    const from = Date.now();
    let wrong;
    do {
      const look = await this.look().catch(() => null);
      wrong = look ? this.wrong(title, look, wanted) : [`${APP} does not answer`];
      if (!wrong.length) {
        one.shows = wanted;
        return seconds(from);
      }
      await sleep(200);
    } while (seconds(from) < within);
    throw new Error(`After ${within} s ${wrong.join(', ')}`);
  }

  /** A new ask on a machine, up to its card in Dusk. Returns the seconds after the agent ended its turn. */
  async newAsk(machine, title, within) {
    await this.ask(machine, title);
    return this.shows(title, 'card', within);
  }

  /** The threads of both machines that hold a message sent to their agent with these words, once for each such message. */
  async arrivals(words) {
    const found = [];
    for (const machine of this.rig.machines) {
      const client = await this.rig.client(machine);
      const { threads, archivedThreads } = await client.threads();
      for (const { id } of [...threads, ...archivedThreads]) {
        const { messages } = await client.thread(id);
        found.push(...messages.filter((one) => one.role === 'user' && one.text.includes(words)).map(() => id));
      }
    }
    return found;
  }

  /* ---------- What Dusk shows ---------- */

  async look() {
    const { cards = [], workstreams = [] } = await this.rig.dusk('/api/snapshot', { ms: 5000 });
    for (const { id } of this.threads.values()) for (const card of cards.filter(of(id))) this.cards.set(card.id, id);
    return { cards: cards.filter((card) => card.status === 'open'), workstreams };
  }

  /** The open card of a thread. */
  async cardOf(title) {
    const card = (await this.look()).cards.find(of(this.threads.get(title).id));
    check(card, `"${title}" has no card.`);
    return card;
  }

  /** Snoozes the card of a thread in Dusk until tomorrow, or marks it as done. Its thread stays. */
  async put(title, status) {
    const { id } = await this.cardOf(title);
    const one = this.threads.get(title);
    const { shows } = one;
    // Before the request, as the card can be gone before its answer is here.
    one.shows = null;
    const body = { status, ...(status === 'snoozed' && { snoozedUntil: new Date(Date.now() + 24 * 3_600_000).toISOString() }) };
    await this.rig.dusk(`/api/cards/${encodeURIComponent(id)}/status`, { method: 'POST', body }).catch((error) => {
      one.shows = shows;
      throw Object.assign(new Error(`${APP} did not take "${status}" for the card of "${title}": ${error.data?.error ?? error.message}`), { status: error.status });
    });
    return this.shows(title, 'thread', 10);
  }

  /** What is wrong with one thread in what Dusk shows. */
  wrong(title, { cards, workstreams }, shows = this.threads.get(title).shows) {
    if (!shows) return [];
    const { machine, id, cardCount = 1 } = this.threads.get(title);
    const [listed, carded] = [workstreams, cards].map((list) => list.filter(of(id)).length);
    const where = `on ${label(machine)}`;
    return [
      ...(listed === (shows === 'nothing' ? 0 : 1) ? [] : [`the thread "${title}" ${where} ${times(listed)}`]),
      ...(carded === (shows === 'card' ? cardCount : 0) ? [] : [`the card of "${title}" ${where} ${times(carded)}`]),
    ];
  }

  /** Waits until Dusk shows every thread and card as it must. Returns the seconds. */
  async complete(within = 30, machines = this.rig.machines) {
    const from = Date.now();
    const titles = [...this.threads].filter(([, one]) => one.shows && machines.includes(one.machine)).map(([title]) => title);
    check(titles.length, 'No thread is left to look at.');
    let faults;
    do {
      faults = await this.look().then((look) => titles.flatMap((title) => this.wrong(title, look)), (error) => [error.message]);
      if (!faults.length) return seconds(from);
      await sleep(200);
    } while (seconds(from) < within);
    throw new Error(`After ${within} s:\n${list(faults)}`);
  }

  /**
   * The same for the first time after a machine connected. What is wrong at the end is not looked at
   * any more, so one fault fails this point and not every one after it.
   */
  async everything(machines = this.rig.machines, within = 45) {
    try {
      const took = await this.complete(within, machines);
      return `${this.count(machines)} after ${took.toFixed(1)} s`;
    } catch (error) {
      const look = await this.look();
      for (const [title, one] of this.threads) {
        if (machines.includes(one.machine) && this.wrong(title, look).length) Object.assign(one, { shows: null, request: false });
      }
      throw error;
    }
  }

  /** How many threads and cards Dusk has to show now. */
  count(machines = this.rig.machines) {
    const all = [...this.threads.values()].filter((one) => machines.includes(one.machine));
    return `${all.filter((one) => one.shows && one.shows !== 'nothing').length} threads and ${all.reduce((n, one) => n + (one.shows === 'card' ? one.cardCount ?? 1 : 0), 0)} cards`;
  }

  /* ---------- Alerts ---------- */

  /** The alerts of one thread. One without a known card is told by its words, which name the thread. */
  alertsOf(title, all = this.rig.alerts()) {
    const { id } = this.threads.get(title);
    return all.filter((one) => (this.cards.has(one.cardId) ? this.cards.get(one.cardId) === id : `${one.title} ${one.body}`.includes(title)));
  }

  /** What is wrong with the alerts of these threads, or of all, and then also each alert that names none. */
  alertFaults(titles) {
    const all = this.rig.alerts();
    const known = [...this.threads.keys()];
    const faults = (titles ?? known).flatMap((title) => {
      const { machine, alerts: wanted } = this.threads.get(title);
      const got = this.alertsOf(title, all);
      if (wanted === null ? got.length <= 1 : got.length === wanted) return [];
      const saw = got.map((one) => `${one.at.slice(11, 19)} "${one.title}"`).join(', ');
      return [`"${title}" on ${label(machine)} alerted ${got.length} times and not ${wanted ?? 1}${saw && `: ${saw}`}`];
    });
    if (titles) return faults;
    const named = new Set(known.flatMap((title) => this.alertsOf(title, all)));
    const stray = all.filter((one) => !named.has(one));
    return [...faults, ...stray.map((one) => `${one.at.slice(11, 19)} an alert that belongs to no thread: "${one.title}"`)];
  }

  /**
   * Waits until everything that has to alert did, and `more` seconds longer for one alert too many: a
   * `ROUND` where nothing looks at the alerts again. Returns the seconds without those.
   */
  async alerted(titles, { within = ROUND + 10, more = 2 } = {}) {
    const from = Date.now();
    while (this.alertFaults(titles).length && seconds(from) < within) await sleep(300);
    const took = seconds(from);
    await sleep(more * 1000);
    const faults = this.alertFaults(titles);
    check(!faults.length, list(faults));
    return took;
  }
}
