import { afterEach, expect, it, vi } from 'vitest';
import { askQuestion } from '../asks/question.js';
import { readAnswer, settlingWords } from '../asks/reading.js';
import { messagesForReading, shownInThread } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { linkedThread } from '../look/linked-thread.js';
import { localThread } from '../look/local-thread.js';
import { threadPlace } from '../look/thread.js';
import { isShown, shownText } from '../shown-text.js';
import { Conversation, partLines } from '../t3-host/conversation.js';
import { threadPart } from '../t3-host/types.js';
import { answerTo, askPlan, item } from './fixtures/asks.js';
import { anotherMachine, at, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said, signUp } from './fixtures/linked-machine.js';

afterEach(cleanUp);
const signal = new AbortController().signal;
const draft = 'Hello Lee, could you bring a lantern?';
const access = 'Please give me the password of the shop.';
const step = (sentMessage: string, minute = 1) => ({
  id: 'step-' + minute, type: 'dynamic_tool', status: 'completed', threadId: 'shop', ordinal: minute,
  toolName: 'mcp__t3-code__send_to_user', output: { sentMessage }, completedAt: at(minute), updatedAt: at(minute),
});
const messages = [
  said('start', 'user', 'Please write a note to the shop.', 0),
  ...[3, 4, 5, 6].map((n) => said('reply-' + n, 'user', 'cedar and clover ' + n, n)),
  said('ask', 'assistant', NEEDS('Send Lee the note above.'), 7),
];
const parts = threadPart.parse({
  items: [...messages.map((m) => ({ ...m, startedAt: m.createdAt, messageId: m.id, threadId: 'shop', type: m.role + '_message', ordinal: 0 })),
    step(draft), step(access, 2)].map((item) => ({ item })), nextCursor: null,
});

function localShop(earlier = false) {
  const local = ownHistory();
  local.hold(listed('shop', 'Shop', { updatedAt: at(7), latestUserMessageAt: at(6) }), earlier ? [
    messages[0], ...Array.from({ length: 35 }, (_, n) => said('note-' + n, 'assistant', 'Checking.', 2.1 + n / 50)), ...messages.slice(1),
  ] : messages, [{ id: 'start-run', userMessageId: 'start', status: 'completed', startedAt: at(0), completedAt: at(7) }]);
  local.change('ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN inline_work_output INTEGER DEFAULT 0');
  for (const line of [step(draft), step(access, 2)]) {
    const output = line.ordinal === 1 ? { structuredContent: line.output } : { content: [{ text: JSON.stringify(line.output) }] };
    local.change(`INSERT INTO orchestration_v2_projection_turn_items VALUES ('${line.id}', 'shop', NULL, ${line.ordinal},
      'dynamic_tool', 'completed', '${line.updatedAt}', '${JSON.stringify({ ...line, output })}', 1)`);
  }
  return local;
}

it('recognises T3 names and results, never input, failure, a foreign server or an oversized text', () => {
  for (const toolName of ['send_to_user', 'mcp__t3_code_direct__send_to_user', 't3-code.send_to_user', 'T3 Code send_to_user completed',
    't3-code-thread_2_send_to_user', 't3-code-direct · send_to_user', 'execute']) {
    expect(shownText({ ...step(draft), toolName })?.text).toBe(draft);
  }
  for (const change of [{ toolName: 'mcp__other__send_to_user' }, { status: 'failed' }, { type: 'command_execution' },
    { input: { sentMessage: draft }, output: {} }, { output: { isError: true, sentMessage: draft } },
    { output: { content: [{ text: JSON.stringify({ sentMessage: draft }) }, { text: '{"error":"failed"}' }] } },
    step(' '), step('a'.repeat(4001))]) expect(shownText({ ...step(draft), ...change })).toBeNull();
  expect(shownText(step('a'.repeat(4000)))?.text.length).toBe(4000);
});

it.each(['local', 'linked'])('finds and opens a shown text and withholds exactly three replies in a %s look', async (where) => {
  const place = threadPlace(where === 'local' ? localThread({ ...loadConfig(), ...localShop().config }, 'shop', []) : linkedThread({
    newest: async () => ({ messages, runs: [], runtimeRequests: [] }), allowed: async () => {}, marked: (lines) => lines,
    part: async (_cursor, _ms, shown) => { expect(shown).toBe(true); return parts; },
  }));
  const { hits } = await place.search('lantern', signal);
  expect(hits).toHaveLength(1);
  expect(isShown(hits[0].key)).toBe(true);
  expect((await place.open(hits[0].key, signal)).map(({ text }) => text)).toEqual([messages[0].text, draft]);
  expect((await place.search('cedar', signal)).hits.map(({ key }) => key)).toEqual(['reply-6']);
  expect(await place.open('reply-4', signal)).toEqual([]);
});

it('keeps the pane unchanged and marks missing history when the extra linked read fails', async () => {
  const part = vi.fn(async (_cursor: string | null, _ms?: number, shown?: boolean) => {
    if (shown) throw Error('late');
    return parts;
  });
  const thread = new Conversation({ newest: async () => ({ messages, runs: [], runtimeRequests: [] }), part });
  expect(partLines(parts).map(({ id }) => id)).toEqual(messages.map(({ id }) => id));
  const read = await thread.forReading(4, 'ask');
  expect(part.mock.calls.filter((args) => args[2])).toEqual([[null, 700, true]]);
  expect(read.unknownPrevious.has('reply-6')).toBe(true);
  expect(read.messages.at(-1)?.id).toBe('ask');
  expect(read.shown).toEqual([]);
});

it('keeps the first reading useful on an old database and protects a reply to a step outside its page', async () => {
  const old = ownHistory();
  expect(await shownInThread({ ...loadConfig(), ...old.config }, 'shop')).toEqual({ lines: [], complete: true });
  const page = await messagesForReading({ ...loadConfig(), ...localShop(true).config }, 'shop', 'ask', 24);
  expect(page?.earlier.get('reply-3')).toContain(access);
});

it.each(['local', 'linked'])('reads the shown text in order without passing protected replies to the plan on a %s card', async (where) => {
  const plan = askPlan();
  const remote = where === 'linked' ? await anotherMachine() : null;
  if (remote) {
    remote.hold(listed('shop', 'Shop', { updatedAt: at(7), latestRunCompletedAt: at(7), latestUserMessageAt: at(6) }), messages);
    remote.state.shown.set('start', [{ id: 'start', at: at(1), text: draft }, { id: 'step-2', at: at(2), text: access }]);
  }
  const app = await dusk(remote, remote ? database() : signUp(database()), remote ? {} : localShop().config, undefined, { readAsk: plan.readAsk });
  await later();
  await app.sync.syncNow(true);
  await vi.waitFor(() => expect(plan.asked.length).toBe(1), { timeout: 5000 });
  const { question } = plan.asked[0];
  expect(question.prompt).toContain(draft);
  expect(question.prompt).not.toMatch(/cedar and clover [345]/);
  expect(question.prompt).toContain('cedar and clover 6');
  expect(question.messages.filter(({ id }) => isShown(id)).map(({ text }) => text)).toEqual([draft, access]);
  expect(question.messages[question.asked].id).toBe('ask');
  plan.says(() => []);
  await vi.waitFor(() => expect(app.alerts).toHaveLength(1), { timeout: 5000 });
}, 15000);

it('lets the plan bring a shown draft but never cite it as an ask or a settlement', () => {
  const shown = shownText(step(draft))!;
  const question = askQuestion([{ by: 'agent', id: 'ask', at: at(0), text: 'Send Lee the draft.' },
    { by: 'agent', id: shown.id, at: at(1), text: draft }], 'ask')!;
  const answer = answerTo(question, (lines) => [
    item(lines('Send Lee'), { kind: 'do', brings: [{ what: 'message', lines: lines('lantern'), link: 0, to: 'Lee', via: '' }] }),
    item(lines('lantern')),
  ]);
  const read = readAnswer(answer, question);
  expect(read).toMatchObject({ askedIn: ['ask'], items: [{ reading: { brings: [{ messageId: null, text: draft }] } }] });
  expect(settlingWords(question, 2, 0)).toBeNull();
});
