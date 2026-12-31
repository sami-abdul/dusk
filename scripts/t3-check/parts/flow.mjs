/** Follow one shop's questions from its file through the inbox to the actual messages on both machines. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { check, Skip } from '../../mac-check/lib/report.mjs';
import { sleep } from '../../t3-rig/lib/rig.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';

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
const words = (one, extra) => [`Answer from Flow to ${one.id}, Web shop, ${one.place ?? 'Cart'}`, one.question, 'Blue', extra].filter(Boolean).join('\n');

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
async function deliveries(rig, to, expected) {
  for (const machine of rig.machines) {
    const client = await rig.client(machine);
    const { threads, archivedThreads } = await client.threads();
    for (const { id } of [...threads, ...archivedThreads]) {
      const { messages } = await client.thread(id);
      const sent = messages.filter((m) => m.role === 'user' && m.text.startsWith('Answer from Flow to ')).map((m) => m.text);
      const wanted = machine === 'laptop' && id === to ? expected : [];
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
  const press = (one) => post('/api/flow/answers', { id: randomUUID(), ask: one.id, answer: 'Blue' });
  const again = async () => {
    await scene.start('dusk');
    await scene.bothConnected();
    await when('the file after restart', (s) => s.flow?.made === list.made);
  };
  const viaPage = async (one, note) => {
    await show(one);
    if (note) await type(note);
    await cdp.click(`${panel(one)} [data-flow-answer="Blue"]`);
    await cdp.waitFor(`${find(row(one))}?.innerText.includes('Answered')`, 'the Answered row');
  };
  const quiet = (ids) => rig.alerts().filter((a) => ids.includes(a.cardId));
  const oldQuestion = 'Should I order the oak chairs or the pine ones?';
  const openThread = (s, id, text) => s.cards.some((c) => c.status === 'open' &&
    (c.threadId === id || c.threadId?.endsWith('/' + id)) && c.summary.includes(text));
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
      await cdp.click(`${panel(draft)} [data-flow-answer="Blue"]`);
      await sent(draft, note);
      await deliveries(rig, list.threads.design, received);
      return 'The page and words stayed. The thread received one answer.';
    });
  } finally {
    await page.close();
  }
}
