import { afterEach, expect, it, vi } from 'vitest';
import { askQuestion } from '../asks/question.js';
import { readAnswer, settlingWords, withLooked } from '../asks/reading.js';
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
  expect(part.mock.calls.filter((args) => args[2])).toEqual([[null, 5_000, true]]);
  expect(read.unknownSteps.has('reply-6')).toBe(true);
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
  expect(question.prompt.indexOf('texts marked "shown"')).toBeGreaterThan(0);
  expect(question.prompt.indexOf('texts marked "shown"')).toBeLessThan(question.prompt.indexOf('All that follows'));
  if ('wrong' in read) throw Error(read.wrong);
  const card = read.items[0];
  card.reading!.missing = { what: 'message', to: 'Lee', says: 'Give me the draft.' };
  const bring = (minute: number) => withLooked(card, { is: 'found', finished: true, pieces: [
    { what: 'message', by: 'agent', messageId: null, text: draft, at: at(minute), who: null, from: null },
  ] }).reading!.brings;
  expect(bring(1)).toHaveLength(1);
  expect(bring(2)).toHaveLength(2);
});

it('lets the pane read while the plan waits for the extra part', async () => {
  const pending = Promise.withResolvers<typeof parts>();
  const started = Promise.withResolvers<void>();
  const thread = new Conversation({
    newest: async () => ({ messages, runs: [], runtimeRequests: [] }),
    part: async (_cursor, _ms, shown) => {
      if (!shown) return parts;
      started.resolve();
      return pending.promise;
    },
  });
  const read = thread.forReading(4, 'ask');
  await started.promise;
  try {
    expect((await thread.page(4)).messages.at(-1)?.id).toBe('ask');
  } finally {
    pending.resolve(parts);
  }
  expect((await read).shown).toHaveLength(2);
});

it('uses the start of the linked part to judge a later page, even with more history before it', async () => {
  const thread = new Conversation({
    newest: async () => ({ messages, runs: [], runtimeRequests: [] }),
    part: async () => ({ ...parts, cursor: 'earlier' }),
  });
  const read = await thread.forReading(2, 'ask');
  expect(read.messages.map((line) => line.id)).toEqual(['reply-6', 'ask']);
  expect(read.unknownSteps.size).toBe(0);
  expect(read.shown).toEqual([]);
  const older = await thread.forReading(3, 'ask');
  expect(older.shown.map((line) => line.text)).toContain(access);
  expect(older.unknownSteps.size).toBe(0);
});

it('marks replies before the first agent words in a partial linked read', async () => {
  const thread = new Conversation({
    newest: async () => ({ messages, runs: [], runtimeRequests: [] }),
    part: async () => ({ cursor: 'earlier', entries: [...parts.entries.slice(2, 6), step(draft, 4.5)] }),
  });
  expect([...(await thread.forReading(5, 'ask')).unknownSteps]).toEqual(['reply-3', 'reply-4']);
});

it('dates a local gap at the first omitted step and lets later replies through', async () => {
  const local = localShop();
  const insert = (n: number) => {
    const line = step(draft, 2 + n / 1000);
    return `('${line.id}', 'shop', NULL, ${n + 2}, 'dynamic_tool', 'completed', '${line.updatedAt}', '${JSON.stringify(line)}', 1)`;
  };
  const config = { ...loadConfig(), ...local.config };
  local.change('INSERT INTO orchestration_v2_projection_turn_items VALUES ' + Array.from({ length: 254 }, (_, i) => insert(i + 1)).join(','));
  expect((await shownInThread(config, 'shop', true)).complete).toBe(true);
  local.change('INSERT INTO orchestration_v2_projection_turn_items VALUES ' + insert(255));
  expect((await shownInThread(config, 'shop')).lines).toHaveLength(257);
  const read = await messagesForReading(config, 'shop', 'ask', 5);
  expect([...read!.unknownPrevious]).toEqual(['reply-3', 'reply-4', 'reply-5']);
  expect([...(await messagesForReading(config, 'shop', 'ask', 3))!.unknownPrevious]).toEqual(['reply-5']);
  expect((await messagesForReading(config, 'shop', 'ask', 2))!.unknownPrevious.size).toBe(0);
});

it('skips undone drafts, unrelated results and failed tool calls without spending the local limit', async () => {
  const local = localShop();
  local.change(`
    UPDATE orchestration_v2_projection_runs SET status = 'rolled_back' WHERE run_id = 'start-run';
    UPDATE orchestration_v2_projection_turn_items SET run_id = 'start-run' WHERE turn_item_id = 'step-1';
    WITH RECURSIVE copies(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM copies WHERE n < 260)
    INSERT INTO orchestration_v2_projection_turn_items
      SELECT 'fake-' || n, 'shop', NULL, n + 2, 'dynamic_tool', 'completed', '${at(3)}',
        json_set('${JSON.stringify(step(draft, 3))}', '$.toolName', 'mcp__unrelated__send_to_user'), 1 FROM copies;
    INSERT INTO orchestration_v2_projection_turn_items VALUES
      ('file', 'shop', NULL, 263, 'dynamic_tool', 'completed', '${at(4)}',
        json_set('${JSON.stringify(step(draft, 4))}', '$.toolName', 'read_file'), 1),
      ('long', 'shop', NULL, 264, 'dynamic_tool', 'completed', '${at(5)}',
        json_set('${JSON.stringify(step(draft, 5))}', '$.toolName', 'execute', '$.output.other', printf('%050000d', 1)), 1);
  `);
  for (const recent of [true, false]) {
    const result = await shownInThread({ ...loadConfig(), ...local.config }, 'shop', recent);
    expect(result.complete).toBe(true);
    expect(result.lines.map((line) => line.text)).toEqual([access]);
  }
});

it.each(['shown', 'unavailable', 'first'])('protects replies in a background ending check when the step is %s', async (mode) => {
  const remote = await anotherMachine();
  const ending = 'Only the account owner can lift the lock.';
  remote.hold(listed('shop', 'Shop', { updatedAt: at(7), latestRunCompletedAt: at(7), latestRunStartedAt: at(6),
    latestUserAuthoredMessageAt: at(6) }), [
    ...(mode === 'first' ? [] : [said('opening', 'assistant', 'Checking the shop.', 0)]),
    said('start', 'user', 'Please check the shop.', 1),
    ...messages.slice(1, -1), said('end', 'assistant', ending, 7),
  ]);
  remote.state.shown.set('start', [{ id: 'before', at: at(2), text: mode === 'first' ? draft : access }]);
  remote.state.shown.set('end', [{ id: 'after', at: at(8), text: 'Later text.' }]);
  if (mode === 'unavailable') remote.state.failParts = 1;
  const readEnding = vi.fn(async (_prompt: string) => ({ data: { quote: '' }, by: 'Test plan' }));
  await dusk(remote, database(), {}, undefined, { readEnding });
  await vi.waitFor(() => expect(readEnding).toHaveBeenCalledOnce(), { timeout: 5000 });
  const prompt = readEnding.mock.calls[0][0];
  expect(prompt).toContain(ending);
  expect(prompt).not.toContain('Later text.');
  expect(prompt).not.toMatch(/cedar and clover [345]/);
  if (mode === 'shown') {
    expect(prompt).toContain(access);
    expect(prompt).toContain('cedar and clover 6');
  } else expect(prompt).not.toContain('cedar and clover 6');
  expect(remote.state.talk.filter((kind) => kind === 'bounded')).toHaveLength(1);
});

it('keeps a short choice when the linked part covers more than the full card page', async () => {
  const before = [
    ...Array.from({ length: 28 }, (_, i) => said('note-' + i, 'assistant', 'Checking the shelves.', i)),
    said('first', 'user', 'Please go on.', 28),
    ...Array.from({ length: 21 }, (_, i) => said('check-' + i, 'assistant', 'Checking the lights.', 29 + i)),
  ];
  const text = await readChoice(before, 26);
  expect(text('choice')).toBe('B2');
});

const shelf = said('ask', 'assistant', NEEDS('Choose a shelf for the lamps.'), 50);
const choice = said('choice', 'user', 'B2', 51);
const early = said('early', 'user', 'Take shelf C3', 3);
const began = said('began', 'assistant', 'I am checking the lamps.', 0);

/** The reply arrives between the card appearing and the plan reading the conversation. */
async function readChoice(before: typeof messages, window: number, { notice = false, work = 0 } = {}) {
  const remote = await anotherMachine();
  remote.hold(listed('shop', 'Shop', { updatedAt: at(50), latestRunCompletedAt: at(50) }), [...before, shelf]);
  remote.state.window = window;
  remote.state.work.set('early', work);
  remote.state.beforeNewest = () => remote.messages.set('shop', [
    ...before, shelf,
    ...(notice ? [{ ...said('notice', 'user', 'The shelf C3 subtask finished.', 50.5), createdBy: 'agent', delegatedCompletion: {} }] : []),
    choice,
  ]);
  const plan = askPlan();
  const app = await dusk(remote, database(), {}, undefined, { readAsk: plan.readAsk });
  await vi.waitFor(() => expect(plan.asked).toHaveLength(1), { timeout: 5000 });
  const { question } = plan.asked[0];
  plan.says(() => []);
  await vi.waitFor(() => expect(app.alerts).toHaveLength(1), { timeout: 5000 });
  return (id: string) => question.messages.find((line) => line.id === id)?.text;
}

it('keeps the answer after a subtask notice without a turn entry', async () => {
  const text = await readChoice([began], 10, { notice: true });
  expect(text('notice')).toBe('The shelf C3 subtask finished.');
  expect(text('choice')).toBe('B2');
});

it('reads only the older replies strictly when the newest part starts ten turns back', async () => {
  const before = [began, said('one', 'user', 'Start here.', 1), said('two', 'user', 'Go on.', 2), early,
    ...Array.from({ length: 9 }, (_, i) => said('next-' + i, 'user', 'Check another shelf.', 4 + i))];
  const text = await readChoice(before, 11);
  expect(text('early')).toBe('Take shelf [redacted]');
  expect(text('choice')).toBe('B2');
});

it('keeps the answer after work pushed an earlier reply out of the newest part', async () => {
  const text = await readChoice([began, early], 5, { work: 20 });
  expect(text('early')).toBe('Take shelf [redacted]');
  expect(text('choice')).toBe('B2');
});

it('keeps later replies strict when the full page starts with an uncertain reply', async () => {
  const before = [early, ...Array.from({ length: 21 }, (_, i) => said('note-' + i, 'assistant', 'Checking.', 4 + i))];
  const text = await readChoice(before, 5);
  expect(text('choice')).toBe('[redacted]');
});

it('omits an uncertain reply from the ending check and keeps the later sentence whole', async () => {
  const remote = await anotherMachine();
  remote.state.window = 3;
  remote.hold(listed('shop', 'Shop', { updatedAt: at(7), latestRunCompletedAt: at(7), latestRunStartedAt: at(6),
    latestUserAuthoredMessageAt: at(6) }), [
    began, early, said('later', 'assistant', 'Which shelf for the lamps?', 5),
    said('choice', 'user', 'Take shelf B2', 6), said('end', 'assistant', 'Only the account owner can lift the lock.', 7),
  ]);
  const readEnding = vi.fn(async (_prompt: string) => ({ data: { quote: '' }, by: 'Test plan' }));
  await dusk(remote, database(), {}, undefined, { readEnding });
  await vi.waitFor(() => expect(readEnding).toHaveBeenCalledOnce(), { timeout: 5000 });
  const prompt = readEnding.mock.calls[0][0];
  expect(prompt).not.toContain('C3');
  expect(prompt).toContain('"by":"person","text":"[redacted]"');
  expect(prompt).toContain('Take shelf B2');
});

it('applies the same protection to a saved answer as to its source reply', () => {
  const question = askQuestion([
    { by: 'agent', id: 'ask', text: 'Which shelves?', at: at(0) },
    { by: 'person', id: 'early', text: early.text, at: at(3), unknownSteps: true },
    { by: 'person', id: 'choice', text: choice.text, at: at(51) },
  ], 'ask', [{ ask: 'First shelf?' }, { ask: 'Second shelf?' }], { answers: {
    0: { text: early.text, said: 'early', answeredAt: at(3) },
    1: { text: choice.text, said: 'choice', answeredAt: at(51) },
  } })!;
  expect(question.prompt).not.toContain('C3');
  expect(question.prompt).toContain('"answered":"B2"');
});
