/** Follow one shop's questions from its file through the inbox to the actual messages on both machines. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';
import { ROUND } from '../lib/scene.mjs';

export const title = 'Questions from a shop list and the answers its agents receive';
const ask = (n) => ({ id: `paint-${n}`, question: `Which color for button ${n}?`, answers: [{ label: 'Blue' }], to: 'design' });
const part = (id, name, asks = []) => ({ id, name, asks });
const field = '[data-flow-dock] textarea';
const row = (one) => `[data-flow-entry="ask:${one.id}"]`;
const panel = (one) => `[data-flow-card="${one.id}"]`;
const find = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const flowCards = (s) => s.cards.filter((c) => c.metadata.flowAsk);
const card = (s, one) => flowCards(s).find((c) => c.metadata.flowAsk === one.id);
const answer = (s, one) => s.flow?.answers.find((a) => a.ask === one.id);
const open = (s, one) => card(s, one)?.status === 'open';
const words = (one, extra) => [`Answer from Flow to ${one.id}, ${one.place ?? 'Web shop, Cart'}`, one.question, 'Blue', extra].filter(Boolean).join('\n');

async function until(what, read, ms = 45_000, every = 250) {
  const end = Date.now() + ms;
  do {
    const value = await read();
    if (value) return value;
    await sleep(every);
  } while (Date.now() < end);
  throw new Error(`Waited ${ms / 1000} s for ${what}.`);
}

/** Check every machine, including archived threads. A copy in the wrong place also counts. */
async function deliveries(rig, to, expected, previous) {
  for (const machine of rig.machines) {
    const client = await rig.client(machine);
    const { threads, archivedThreads } = await client.threads();
    for (const { id } of [...threads, ...archivedThreads]) {
      const { messages } = await client.thread(id);
      const sent = messages.filter((m) => m.role === 'user' && m.text.startsWith('Answer from Flow to ')).map((m) => m.text);
      const wanted = machine !== 'laptop' ? [] : id === to ? expected : id === previous?.to ? previous.expected : [];
      check(JSON.stringify(sent) === JSON.stringify(wanted),
        `On ${machine} in ${id}, expected ${JSON.stringify(wanted)}, read ${JSON.stringify(sent)}.`);
    }
  }
}

export async function run({ report, rig, scene, out }) {
  if (!(await begin({ report, scene }))) return;
  const page = await Page.open(rig.duskUrl, out);
  const { cdp, navigate } = page.browser;
  const js = (code) => cdp.evalJs(code);
  const snapshot = () => rig.dusk('/api/snapshot', { ms: 5000 });
  const when = (what, ok, ms, every) => until(what, async () => {
    const s = await snapshot();
    return ok(s) && s;
  }, ms, every);
  const post = (url, body) => rig.dusk(url, { method: 'POST', body });
  const file = path.join(rig.home('laptop'), 'flow.json');
  const settings = path.join(rig.home('laptop'), '.config', 'command-inbox', 'workspaces.json');
  const questions = Array.from({ length: 12 }, (_, i) => ask(i + 1));
  const [first, undo, second, third, draft, ...rest] = questions;
  const cart = part('cart', 'Cart', [...questions]);
  const pay = part('pay', 'Payment');
  const list = { version: 1, threads: {}, products: [{ id: 'shop', name: 'Web shop', parts: [cart, pay] }] };
  let date = Date.now();
  const write = (content) => {
    list.made = new Date(++date).toISOString();
    fs.writeFileSync(file + '.new', content ?? JSON.stringify(list));
    fs.renameSync(file + '.new', file);
  };
  const read = () => {
    write();
    return when(`the shop list of ${list.made}`, (s) => s.flow?.made === list.made, 48_000, 1000);
  };
  const inbox = async () => {
    await navigate(`${rig.duskUrl}/?view=inbox`);
    await cdp.waitFor(find('[data-queue-row]'), 'the inbox');
  };
  const show = async (one, line = 'cart') => {
    if (!await js(`!!${find('[data-flow-page]')}`)) await cdp.click('[data-nav="flow"]');
    const button = `[data-flow-line="part:${line}"] .flow-line-asks`;
    await cdp.waitFor(find(button), `questions about ${line}`);
    if (!await js(`${find(button)}.ariaExpanded === 'true'`)) await cdp.click(button);
    await cdp.waitFor(find('[data-flow-entry]'), 'the rows');
    if (await js(`!!${find('.flow-all')}`)) await cdp.click('.flow-all');
    if (!await js(`!!${find(panel(one))}`)) await cdp.click(row(one));
    await cdp.waitFor(find(panel(one)), one.question);
  };
  const typed = (text) => cdp.waitFor(`${find(field)}?.value === ${JSON.stringify(text)}`, `the words "${text}"`);
  const type = async (text) => {
    await cdp.click(field);
    await js(`${find(field)}.focus()`);
    await cdp.type(text);
    await typed(text);
  };
  const received = [];
  const thread = async () => (await rig.client('laptop')).thread(list.threads.design);
  const prepare = (one) => rig.script('laptop', list.threads.design, [{ say: `I painted ${one.id} blue.` }]);
  const sent = async (one, extra) => {
    const s = await when(`delivery of ${one.id}`, (s) => ['sent', 'back'].includes(answer(s, one)?.state));
    check(answer(s, one).state === 'sent', answer(s, one).why);
    check(card(s, one)?.status === 'done', `${one.id} stayed open.`);
    const expected = words(one, extra);
    await until(`the message for ${one.id} in T3`, async () => (await thread()).messages.some((m) => m.role === 'user' && m.text === expected));
    received.push(expected);
  };
  const press = (one) => ({ id: randomUUID(), ask: one.id, answer: 'Blue' });
  const again = async () => {
    await scene.start('dusk');
    await scene.bothConnected();
    await when('the file after restart', (s) => s.flow?.made === list.made);
  };
  const choose = async (button) => {
    // A second click within 700 ms belongs to the question that just left this spot.
    await sleep(850);
    await cdp.click(button);
  };
  const viaPage = async (one, note) => {
    await show(one);
    if (note) await type(note);
    await choose(`${panel(one)} [data-flow-answer="Blue"]`);
    await cdp.waitFor(`${find(row(one))}?.innerText.includes('Answered')`, 'the Answered row');
  };
  const quiet = (ids) => rig.alerts().filter((a) => ids.includes(a.cardId));
  const oldQuestion = 'Should I order the oak chairs or the pine ones?';
  const inThread = (c, id) => c.status === 'open' && (c.threadId === id || c.threadId?.endsWith('/' + id));
  const openThread = (s, id, text) => s.cards.some((c) => inThread(c, id) && c.summary.includes(text));
  try {
    await cdp.setViewport({ width: 1440, height: 900, scale: 1 });
    await rig.wantAlerts();
    await report.point('Without a list the inbox and its numbers stay the same', async () => {
      await inbox();
      const numbers = () => js(`[...document.querySelectorAll('[data-nav]')].map(n=>n.innerText).join('|')`);
      const before = await numbers();
      await navigate(`${rig.duskUrl}/?view=flow`);
      await cdp.waitFor(find('[data-queue-row]'), 'the inbox instead of Flow');
      const s = await snapshot();
      check(!s.flow && !flowCards(s).length && !await js(`!!${find('[data-nav="flow"]')}`), 'Flow appeared without a file.');
      check(before === await numbers(), 'The numbers changed after opening the link.');
      return 'No tab or card. The same counts after following a link to Flow.';
    });

    const ready = await report.point('The first list brings twelve quiet cards after the others', async () => {
      list.threads.shop = await rig.thread('laptop', { title: 'Furnish the shop', by: 'agent', steps: [{ say: oldQuestion }] });
      list.threads.design = await rig.thread('laptop', { title: 'Paint the shop', steps: [{ say: 'The palette is ready.' }] });
      await scene.stop('dusk');
      const config = fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')) : {};
      fs.mkdirSync(path.dirname(settings), { recursive: true });
      fs.writeFileSync(settings, JSON.stringify({ ...config, flowFile: '~/flow.json' }));
      write();
      await again();
      const s = await when('the earlier question in the named thread', (s) => openThread(s, list.threads.shop, oldQuestion));
      const ids = questions.map((one) => card(s, one)?.id);
      check(flowCards(s).length === 12 && questions.every((one) => open(s, one)), 'Expected twelve open cards.');
      await inbox();
      await cdp.waitFor(find(`[data-queue-row][data-card-id="${ids.at(-1)}"]`), 'the last question');
      const rows = await js(`[...document.querySelectorAll('[data-queue-row]')].map(n=>n.dataset.cardId)`);
      check(rows.length > 12 && ids.every((id, i) => rows.at(i - 12) === id), 'The questions are out of order.');
      await show(first);
      await sleep(ROUND * 1000);
      check(!quiet(ids).length, 'The first list alerted.');
      return 'Flow opened, twelve cards came last in number order and none alerted.';
    });
    if (!ready) return;

    await report.point('The agent receives the choice and note from the page exactly once', async () => {
      const note = 'Use the darker shade.';
      prepare(first);
      await viaPage(first, note);
      await sent(first, note);
      await until('the agent’s reply', async () => (await thread()).messages.some((m) => m.role === 'assistant' && m.text === `I painted ${first.id} blue.`));
      await deliveries(rig, list.threads.design, received);
      return 'The row said Answered and the card closed. Only the design thread received the exact four lines and its agent replied.';
    });

    await report.point('Undo restores the words and keeps them out of T3 for a minute', async () => {
      const note = 'Try the lighter shade.';
      await viaPage(undo, note);
      await cdp.clickText('Undo');
      await typed(note);
      await sleep(60_000);
      check(open(await snapshot(), undo), 'The card did not reopen.');
      await deliveries(rig, list.threads.design, received);
      return 'The note returned to the field. No new message reached either server.';
    });

    await report.point('Two quick answers reach the same thread in order', async () => {
      for (const one of [second, third]) {
        prepare(one);
        await viaPage(one);
      }
      const both = await snapshot();
      check(answer(both, second)?.state === 'waiting' && answer(both, third)?.state === 'waiting',
        'Both presses must be waiting together before either answer leaves.');
      await sent(second);
      await sent(third);
      await deliveries(rig, list.threads.design, received);
      return 'Both answers arrived once in press order.';
    });

    await report.point(`A partly typed answer survives a restart of ${APP}`, async () => {
      const note = 'Use a darker';
      await show(draft);
      await type(note);
      await scene.stop('dusk');
      await again();
      await typed(note);
      prepare(draft);
      await choose(`${panel(draft)} [data-flow-answer="Blue"]`);
      await sent(draft, note);
      await deliveries(rig, list.threads.design, received);
      return 'The page and words stayed. The thread received one answer.';
    });

    for (const [i, delay] of [200, 4900, 5100, 5400].entries()) {
      await report.point(`Kill ${APP} ${delay / 1000} s after a press`, async () => {
        const one = rest[i];
        prepare(one);
        // Start the timer process before the press. Even the shortest trial then has no Docker startup in it.
        const killed = await rig.exec('laptop', ['node', '-e', `
          const pid = Number(require('node:fs').readFileSync('/tmp/dusk.pid', 'utf8'));
          const [url, body, delay] = process.argv.slice(1);
          fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(5000) })
            .then(async response => {
              if (!(await response.json()).taken) throw new Error('The press was refused.');
              setTimeout(() => {
                process.kill(pid, 'SIGKILL');
                console.log(Date.now());
              }, Number(delay));
            });
        `, `${rig.duskUrl}/api/flow/answers`, JSON.stringify(press(one)), String(delay)]);
        await until('the server to stop', async () => !await rig.running('laptop', 'dusk'));
        await again();
        const s = await when('delivery or return', (s) => ['sent', 'back'].includes(answer(s, one)?.state), 145_000);
        const result = answer(s, one);
        const elapsed = Number(killed) - Date.parse(result.at);
        check(Math.abs(elapsed - delay) < 100, `Tried for ${delay} ms, stopped at ${elapsed} ms.`);
        if (result.state === 'sent') await sent(one);
        else check(open(s, one) && result.why, 'The answer came back without an open question and a reason.');
        await deliveries(rig, list.threads.design, received);
        return `Stopped after ${elapsed} ms. ${result.state === 'sent' ? 'One copy in T3.' : 'Open again. ' + result.why}`;
      });
    }

    for (const [i, seconds] of [15, 90, 135].entries()) {
      await report.point(`T3 is away for ${seconds} seconds after a press`, async () => {
        const one = [rest[4], rest[5], undo][i];
        const id = card(await snapshot(), one).id;
        const before = quiet([id]).length;
        prepare(one);
        const request = { ...press(one), words: 'Use the darker shade.' };
        check((await post('/api/flow/answers', request)).taken, 'The press was refused.');
        let waited = false;
        await scene.stop('laptop');
        try {
          check(!await rig.running('laptop', 't3'), 'T3 did not stop.');
          const pending = answer(await snapshot(), one);
          check(pending?.id === request.id && ['waiting', 'going'].includes(pending.state),
            'The answer was no longer pending when T3 stopped.');
          await sleep(seconds * 1000);
          waited = true;
        } finally {
          await scene.start('laptop');
          if (!waited) await scene.online('laptop', 60);
        }
        // After 90 seconds the delivery deadline can fall on either side of automatic reconnection.
        const started = Date.now();
        const [online, { s, at }] = await Promise.all([
          scene.online('laptop', 60),
          when('delivery or return after the outage', (s) => ['sent', 'back'].includes(answer(s, one)?.state), 60_000)
            .then((s) => ({ s, at: Date.now() })),
        ]);
        const result = answer(s, one);
        const returned = result.state === 'back';
        const elapsed = at - Date.parse(result.at);
        check(result.id === request.id && result.answer === request.answer && result.words === request.words,
          'The answer changed during the outage.');
        check(seconds === 90 || returned === (seconds === 135), `Unexpected ${result.state} after ${seconds} seconds offline.`);
        if (returned) {
          check(open(s, one) && result.why?.trim(), 'The answer came back without an open question and a reason.');
          if (seconds === 90) {
            const connected = started + online * 1000;
            check(elapsed >= 120_000, `The answer came back after only ${elapsed / 1000} s. ${result.why}`);
            check(at - connected < 15_000, `The link was back for ${(at - connected) / 1000} s before the return. ${result.why}`);
          }
          await until('the alert', () => quiet([id]).length > before);
          await sleep(ROUND * 1000);
        } else {
          check(card(s, one)?.resolutionNote === `${request.answer}\n${request.words}`, 'The card lost the answer.');
          await sent(one, request.words);
        }
        await deliveries(rig, list.threads.design, received);
        const count = quiet([id]).length - before;
        check(count === Number(returned), `Got ${count} alerts for this question.`);
        const outcome = returned ? `Open again with the words and one alert. No copy in T3. ${result.why}` : 'Card closed. One copy in T3.';
        return `${outcome} Observed ${(elapsed / 1000).toFixed(1)} s after the press. The link took ${online} s after startup.`;
      });
    }

    await report.point('A later list names another thread opened by an agent', async () => {
      const question = 'Should I order the large boxes or the small ones?';
      const id = await rig.thread('laptop', { title: 'Boxes for the shop', by: 'agent', steps: [{ say: question }] });
      const old = list.threads.shop;
      list.threads.shop = id;
      await read();
      await when('the plain question', (s) => openThread(s, id, question));
      rig.script('laptop', id, [{ ask: { question: 'Which size?', options: ['Small', 'Large'] } }]);
      await rig.thread('laptop', { title: 'Ask for a choice', steps: [
        { tool: 't3_thread_send', input: { threadId: id, message: 'Ask with a form.' } },
        { say: 'I asked for a form.' },
      ] });
      const client = await rig.client('laptop');
      await until('a pending form in T3', async () => (await client.thread(id)).runtimeRequests.some((r) => r.status === 'pending'));
      const s = await when('the form from T3 in Needs you', (s) => s.cards.some((c) => inThread(c, id) && c.metadata.t3Question), 90_000, 1000);
      check(openThread(s, old, oldQuestion), 'The earlier thread lost its question.');
      return 'A plain question and a form appeared without a person writing there. The old thread still waits.';
    });

    const one = rest[6];
    const saved = card(await snapshot(), one);
    await report.point('Ten edits, a move, removal and return keep one card, two new questions alert together', async () => {
      const same = (s) => {
        const c = card(s, one);
        check(c?.status === 'open' && c.id === saved.id && c.summary === one.question && c.askCreatedAt === saved.askCreatedAt &&
          c.metadata.flowOrder === saved.metadata.flowOrder && flowCards(s).filter((c) => c.metadata.flowAsk === one.id).length === 1,
        'The card changed place, kept an old question or appeared twice.');
      };
      const prefix = 'For the first version of the brand new shop today'.split(' ');
      while (prefix.length) {
        one.question = [...prefix, 'which color for button twelve?'].join(' ');
        same(await read());
        prefix.shift();
      }
      cart.asks.pop();
      pay.asks.push(one);
      same(await read());
      pay.asks.pop();
      check(!open(await read(), one), 'The removed question stayed open.');
      pay.asks.push(one);
      same(await read());
      check(quiet([saved.id]).length === 0, 'An edit or a return alerted.');
      const pair = [ask(13), ask(14)];
      cart.asks.push(...pair);
      const s = await read();
      const ids = pair.map((q) => card(s, q).id);
      await until('one alert for the pair', () => quiet(ids).length);
      await sleep(ROUND * 1000);
      check(quiet([saved.id]).length === 0, 'The returned question alerted late.');
      const alerts = quiet(ids);
      check(alerts.length === 1 && alerts[0].title === '2 questions in Flow', 'Expected one alert naming exactly two questions.');
      return 'The card kept its ID and order without alerting. Two new cards made one alert.';
    });

    await report.point('Not now until tomorrow survives three lists and ends with the answer', async () => {
      const snoozedUntil = new Date(Date.now() + 86_400_000).toISOString();
      await post(`/api/cards/${saved.id}/status`, { status: 'snoozed', snoozedUntil });
      for (let i = 1; i <= 3; i++) {
        one.question = `Which color for version ${i}?`;
        const c = card(await read(), one);
        check(c?.status === 'snoozed' && c.snoozedUntil === snoozedUntil, 'A new list brought the question back early.');
      }
      await inbox();
      check(!await js(`!!${find(`[data-queue-row][data-card-id="${saved.id}"]`)}`), 'The postponed card is in Needs you.');
      await show(one, 'pay');
      prepare(one);
      await choose(`${panel(one)} [data-flow-answer="Blue"]`);
      await sent({ ...one, place: 'Web shop, Payment' });
      await deliveries(rig, list.threads.design, received);
      return 'The card stayed in Later. The page closed it and the answer arrived once.';
    });

    await report.point('A broken or missing file leaves the last good list on screen', async () => {
      const health = (s) => s.health.find((h) => h.id === 'flow');
      const keep = (s) => flowCards(s).map((c) => [c.id, c.status, c.summary]).sort();
      const before = await snapshot();
      const same = async (s) => {
        check(JSON.stringify(keep(s)) === JSON.stringify(keep(before)), 'The cards changed.');
        check(await js(`!!${find(row(one))}`), 'The row vanished from the page.');
      };
      write('{');
      await same(await when('bad JSON in Health', (s) => health(s)?.state === 'degraded' && health(s).summary.includes('JSON'), 48_000, 1000));
      fs.unlinkSync(file);
      await same(await when('missing file in Health', (s) => health(s)?.summary.includes('no file'), 48_000, 1000));
      const s = await read();
      await same(s);
      check(health(s)?.state === 'ok', 'Flow stayed in trouble.');
      return 'The page and cards stayed. Health reported bad JSON, a missing file and then a successful read.';
    });

    const big = ask(101);
    await report.point('Open a list of 2,500 points, a color and a card in under a second each', async () => {
      await inbox();
      cart.asks = pay.asks = [];
      list.points = Array.from({ length: 2500 }, (_, i) => ({
        id: 'p' + i, part: 'cart', state: 'stuck', title: `Button ${i}`.padEnd(i % 25 ? 10 : 3000, 'a'),
        ask: i < 80 ? (i ? ask(101 + i) : big) : undefined,
      }));
      const s = await read();
      const reading = await rig.dusk('/api/flow');
      check(reading.list.points.length === 2500 && reading.list.points[0].title.length === 3000, 'The big list was cut short.');
      check(flowCards(s).filter((c) => c.status === 'open').length === 80, 'Expected 80 open cards.');
      await cdp.waitFor(find(`[data-queue-row][data-card-id="${card(s, big).id}"]`), 'the new inbox');
      const measure = (button, shows) => js(`(async () => {
        const at = performance.now();
        ${find(button)}.click();
        const paint = () => new Promise(resolve => requestAnimationFrame(resolve));
        while (!${find(shows)} && performance.now() - at < 5000) await paint();
        if (!${find(shows)}) throw new Error('Missing ' + ${JSON.stringify(shows)});
        await paint();
        return Math.round(performance.now() - at);
      })()`);
      const color = '[data-flow-line="part:cart"] [data-state="stuck"]';
      const times = [await measure('[data-nav="flow"]', color),
        await measure(color, '[data-flow-entry="entry:p0"]'),
        await measure('[data-flow-entry="entry:p0"]', '[data-flow-card="p0"]')];
      const result = `Page, color and card took ${times.join(', ')} ms.`;
      check(times.every((t) => t < 1000), result);
      return result;
    });

    await report.point('Answer on the card in Needs you', async () => {
      await page.card(card(await snapshot(), big).id);
      const button = `[data-flow-ask="${big.id}"] [data-flow-answer="Blue"]:enabled`;
      await cdp.waitFor(find(button), 'the Blue answer on the question in Needs you', 15_000);
      prepare(big);
      await choose(button);
      await sent({ ...big, place: 'p0' });
      await deliveries(rig, list.threads.design, received);
      return 'The card closed and its answer reached the agent once.';
    });

    await report.point('Answer before Dusk has read the new ID for the same thread name', async () => {
      const one = list.points[1].ask;
      const previous = { to: list.threads.design, expected: [...received] };
      const next = await rig.thread('laptop', { title: 'Paint the new shop', steps: [{ say: 'The new palette is ready.' }] });
      const button = `[data-flow-ask="${one.id}"] [data-flow-answer="Blue"]:enabled`;
      // Leave room for Undo before the next 30-second poll, even on a busy machine.
      let s;
      for (let attempt = 1; attempt <= 3; attempt++) {
        s = await read();
        const readAt = Date.now();
        await page.card(card(s, one).id);
        await cdp.waitFor(find(button), 'the next Blue answer', 15_000);
        await sleep(850);
        if (Date.now() - readAt <= 15_000) break;
        check(attempt < 3, 'The card took over 15 seconds to open after each of three reads.');
      }
      list.threads.design = next;
      prepare(one);
      write();
      await cdp.click(button);
      const waiting = await when('the press before the next read', (s) => answer(s, one)?.state === 'waiting');
      check(waiting.flow.made === s.flow.made, 'Dusk had already read the new ID before the press.');
      await sent({ ...one, place: 'p1' });
      await deliveries(rig, next, [received.at(-1)], previous);
      return 'The new design thread received the answer once. The old one received no more messages.';
    });
  } finally {
    await page.close();
  }
}
