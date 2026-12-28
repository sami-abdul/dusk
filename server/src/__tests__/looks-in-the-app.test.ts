import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setPersonTimeZone } from '../person-time.js';
import type { AboutLook } from '../look/looker.js';
import type { StepAnswer } from '../look/question.js';
import type { AtOnceAnswer } from '../services/ask-at-once.js';
import { AutomationService } from '../services/automation.js';
import type { InboxCard } from '../types.js';
import { askPlan, item } from './fixtures/asks.js';
import { anotherMachine, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said, type Said } from './fixtures/linked-machine.js';

/** An ask whose text stands 3,000 messages before it, on this computer and on a paired one, with the whole app around it. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));
afterEach(cleanUp);

const ORDER = 'Ask Kim what runs in production and on which terms.\nAsk Kim to confirm today that the door needs a key.';
const BETWEEN: Said[] = Array.from({ length: 3_000 }, (_, at) => (at % 60 === 59 ? said(`user-${at}`, 'user', 'Go ahead.', 2 + at / 100)
  : said(`agent-${at}`, 'assistant', at % 3 ? `Kim has seen step ${at}.` : `Step ${at} of the website is done.`, 2 + at / 100)));
const THREAD: Said[] = [
  said('begin', 'user', 'Do the website, please.', 0), said('order', 'user', ORDER, 1), said('filed', 'assistant', 'I filed both as WEB-63 and WEB-64.', 1.5), ...BETWEEN,
  said('moved', 'assistant', 'I moved WEB-63 and WEB-64 to Tuesday 29 Dec.', 40), said('go', 'user', 'Thanks, go on.', 41),
];
const ASK = 'Tomorrow, send Kim the WEB-63 and WEB-64 questions';

it.each(['here', 'linked', 'linked, without a search'])('finds what a card leaves out in a long thread: %s', async (where) => {
  const t3 = where === 'here' ? null : await anotherMachine();
  if (t3) {
    t3.state.canSearch = where === 'linked';
    t3.state.window = 60;
    t3.state.part = 500;
  }
  const own = t3 ? null : ownHistory();
  const asks = said('ask', 'assistant', NEEDS(ASK), 50);
  const { updatedAt } = asks;
  (t3 ?? own)!.hold(listed('website', 'Website', { latestRunStartedAt: said('', 'user', '', 41).createdAt, latestRunCompletedAt: updatedAt, updatedAt }), [...THREAD, asks]);
  const plan = askPlan();
  const steps: { prompt: string; about: AboutLook; answer: (answer: AtOnceAnswer<StepAnswer>) => void }[] = [];
  const inbox = await dusk(t3, database(), { ...own?.config }, undefined, {
    readAsk: plan.readAsk, lookStep: (prompt, about) => new Promise((answer) => { steps.push({ prompt, about, answer }); }),
  });
  await later();
  await inbox.sync.syncNow(true);
  await vi.waitFor(() => expect(plan.asked.length).toBeGreaterThan(0), { timeout: 5_000 });
  plan.says((at) => [item(at('send Kim'), { guesses: [1], kind: 'do', ask: 'Send Kim the questions from WEB-63 and WEB-64.', brings: [{ what: 'message', lines: [], link: 0, to: 'Kim', via: '' }] })]);
  const card = async (): Promise<InboxCard> => (await inbox.board()).Website;
  await vi.waitFor(() => expect(steps).toHaveLength(1), { timeout: 15_000 });
  // The card stands meanwhile.
  expect((await card()).items[0].reading?.missing).toMatchObject({ to: 'Kim', isLookedFor: true });

  type Looked = { entries?: { n: number; around: string }[]; messages?: { n: number; by: string; text: string }[] };
  const looked = (prompt: string) => (JSON.parse(prompt.slice(prompt.indexOf('{"now"'))) as { looked: Looked[] }).looked;
  // The words of the order name no ticket. The agent's answer to it does, and the order comes with that.
  const filed = looked(steps[0].prompt).flatMap(({ entries }) => entries ?? []).find(({ around }) => around.includes('I filed both'))!;
  steps[0].answer({ data: { look: [{ find: '', in: '', open: [filed.n] }], found: [], finished: false, state: 'looking' }, by: 'Haiku 5.5' });
  await vi.waitFor(() => expect(steps).toHaveLength(2), { timeout: 15_000 });
  const order = looked(steps[1].prompt).flatMap(({ messages }) => messages ?? []).find(({ text }) => text.includes('Ask Kim what runs'))!;
  expect(order.by).toBe('person');
  const [first, last] = [...order.text.matchAll(/(\d+)\| Ask/g)].map(([, line]) => Number(line));
  steps[1].answer({ data: { look: [], found: [{ first, last }], finished: false, state: 'found' }, by: 'Haiku 5.5' });
  await vi.waitFor(async () => expect((await card()).items[0].reading?.brings).toMatchObject([{ to: 'Kim', text: ORDER, isNotes: true, messageId: 'order' }]), { timeout: 5_000 });
  expect((await card()).items[0].reading?.missing).toMatchObject({ says: 'Give me the exact text for Kim, ready to copy.' });
  expect((await card()).items[0].reading?.missing?.isLookedFor).toBeUndefined();
  expect(steps).toHaveLength(2);
}, 40_000);

it.each([true, false])('looks in the notes on this computer only once the person agreed to it: %s', async (mayLook) => {
  vi.spyOn(AutomationService.prototype, 'mayLook', 'get').mockReturnValue(mayLook);
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'look-app-'));
  const text = 'Hi Kim, what runs in production, and on which terms?';
  fs.mkdirSync(path.join(vaultDir, 'meetings'));
  fs.writeFileSync(path.join(vaultDir, 'meetings', '2023-03-01-kim-sato-whatsapp.md'), `---\ntitle: "Kim Sato on WhatsApp"\n---\n\n[2023-03-01 09:00:00 +00:00] [id A1] Robin Vale: ${text}\n`);
  try {
    const own = ownHistory();
    const asks = said('ask', 'assistant', NEEDS(ASK), 50);
    own.hold(listed('website', 'Website', { latestRunStartedAt: said('', 'user', '', 41).createdAt, latestRunCompletedAt: asks.updatedAt, updatedAt: asks.updatedAt }), [...THREAD.slice(0, 3), asks]);
    const plan = askPlan();
    const prompts: string[] = [];
    const inbox = await dusk(null, database(), { ...own.config, vaultDir, operatorNames: ['Robin Vale'] }, undefined, {
      readAsk: plan.readAsk, lookStep: async (prompt) => {
        prompts.push(prompt);
        const { looked } = JSON.parse(prompt.slice(prompt.indexOf('{"now"'))) as { looked: { entries?: { n: number; in: string }[] | number; messages?: { text: string }[] }[] };
        const line = Number(/(\d+)\| Hi Kim/.exec(JSON.stringify(looked))?.[1] ?? 0);
        const note = looked.flatMap(({ entries }) => (Array.isArray(entries) ? entries : [])).find((one) => one.in === 'notes');
        const step: Partial<StepAnswer> = line ? { found: [{ first: line, last: line }], finished: true, state: 'found' }
          : prompts.length === 1 ? { look: [{ find: 'Kim production terms', in: '', open: [] }] } : note ? { look: [{ find: '', in: '', open: [note.n] }] } : { state: 'not there' };
        return { data: { look: [], found: [], finished: false, state: 'looking', ...step }, by: 'Haiku 5.5' };
      },
    });
    await later();
    await inbox.sync.syncNow(true);
    await vi.waitFor(() => expect(plan.asked.length).toBeGreaterThan(0), { timeout: 5_000 });
    plan.says((at) => [item(at('send Kim'), { guesses: [1], kind: 'do', ask: 'Send Kim the questions from WEB-63 and WEB-64.', brings: [{ what: 'message', lines: [], link: 0, to: 'Kim', via: '' }] })]);
    await vi.waitFor(async () => {
      const { reading } = (await inbox.board()).Website.items[0];
      if (mayLook) expect(reading?.brings).toMatchObject([{ to: 'Kim', text, from: { place: 'Notes' } }]);
      else expect(reading?.missing).toMatchObject({ looked: { searched: [], unread: [] } });
    }, { timeout: 15_000 });
    expect(prompts.some((prompt) => prompt.includes('Hi Kim'))).toBe(mayLook);
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
}, 40_000);
