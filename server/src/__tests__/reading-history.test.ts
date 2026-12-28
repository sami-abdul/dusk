import { afterEach, expect, it } from 'vitest';
import { asksForAccessBefore } from '../asks/reading.js';
import { askQuestion } from '../asks/question.js';
import { loadConfig } from '../config.js';
import { getThreadTimelineMessagesWithMeta, hashReplyText, messagesForReading } from '../collectors/t3.js';
import { Conversation } from '../t3-host/conversation.js';
import { askPlan } from './fixtures/asks.js';
import { Store } from '../db.js';
import { at, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said } from './fixtures/linked-machine.js';

afterEach(cleanUp);

const history = () => [
  said('ask', 'assistant', 'Check the credit.', 0),
  { ...said('reply', 'user', 'Lee manages the credit.', 1), runId: 'answer' },
  { ...said('end', 'assistant', 'Lee owns the credit.', 2), runId: 'answer' },
  ...Array.from({ length: 2997 }, (_, i) => i % 2 ? said('scheduled-task-message:' + i, 'user', 'Check the service.', i + 3)
    : said('agent-' + i, 'assistant', 'Nothing changed.', i + 3)),
];

it('finds a local reply and its run ending beyond the recent page', async () => {
  const local = ownHistory();
  local.hold(listed('price', 'Yearly price'), history());
  const config = { ...loadConfig(), ...local.config };
  const recent = await getThreadTimelineMessagesWithMeta(config, 'price', 24);
  expect(recent?.messages.map(({ id }) => id)).not.toContain('reply');
  const page = await messagesForReading(config, 'price', 'ask', 24);
  expect(page?.messages.slice(0, 3).map(({ id }) => id)).toEqual(['ask', 'reply', 'end']);
  expect(page?.messages.at(-1)?.id).toBe('agent-2996');
  expect(page!.messages).toHaveLength(3000);
});

it('reads back to the linked ask even when the first page is full', async () => {
  const messages = history();
  const thread = new Conversation({
    newest: async () => ({ messages: messages.slice(-30), runs: [], runtimeRequests: [] }),
    part: async (cursor) => {
      const end = Number(cursor ?? messages.length);
      const start = Math.max(0, end - 100);
      return { cursor: start ? String(start) : null, entries: messages.slice(start, end).map(({ id, role, text, createdAt, createdBy }, index) => ({
        messageId: id, type: role + '_message', threadId: 'price', text, createdBy, startedAt: createdAt, updatedAt: createdAt, ordinal: start + index,
      })) };
    },
  });
  const page = await thread.forReading(24, 'ask');
  expect(page.messages.slice(0, 3).map(({ id }) => id)).toEqual(['ask', 'reply', 'end']);
  expect(page.messages.at(-1)?.id).toBe('agent-2996');
});

const report = 'Renew the shop sign-in before Friday. ' + 'All tests pass. '.repeat(90) + '\nNeeds operator: top up the phone credit.';
const answer = "Why are you asking me for that? It is Lee's job.";
it.each([report, 'What is the password of the shop?'].map((text, index) => ({ text, access: index === 1 })))('reads the exchange across local and linked checks, access $access', async ({ text, access }) => {
  const local = ownHistory();
  const messages = [
    said('ask', 'assistant', 'Check the credit.', 0),
    said('first', 'user', 'Green for the menu.', 1),
    said('request', 'assistant', text, 2),
    ...Array.from({ length: 80 }, (_, i) => i % 2 ? said('run-' + i, 'assistant', 'All green.', i + 3)
      : said('scheduled-task-message:' + i, 'user', 'Check the service.', i + 3)),
    said('last', 'user', answer, 83),
  ];
  local.hold(listed('price', 'Yearly price'), messages);
  const page = await messagesForReading({ ...loadConfig(), ...local.config }, 'price', 'ask', 24);
  const linked = new Conversation({
    newest: async () => ({ messages: messages.slice(-24), runs: [], runtimeRequests: [] }),
    part: async () => ({ cursor: null, entries: messages.map(({ id, role, text, createdAt, createdBy }, ordinal) => ({
      messageId: id, type: role + '_message', threadId: 'price', text, createdBy, startedAt: createdAt, updatedAt: createdAt, ordinal,
    })) }),
  });
  for (const { messages: lines } of [page!, await linked.forReading(24, 'ask')]) {
    expect(lines.map(({ id }) => id)).toContain('request');
    const question = askQuestion(lines.map(({ id, role, text, createdAt }) => ({
      id, at: createdAt, text, askedForSecret: lines === page!.messages && asksForAccessBefore(page!.earlier.get(id) ?? []), by: role === 'assistant' ? 'agent' : id.startsWith('scheduled-') ? 'other' : 'person',
    })), 'ask')!;
    expect(question.messages.find(({ id }) => id === 'last')?.text).toBe(access ? '[redacted]' : answer);
    expect(question.messages.find(({ id }) => id === 'first')?.text).toBe('Green for the menu.');
  }
});

it('keeps a reply when 150 earlier agent messages have turn items', async () => {
  const local = ownHistory();
  const messages = [
    said('ask', 'assistant', 'Which colour?', 0),
    ...Array.from({ length: 150 }, (_, i) => said('update-' + i, 'assistant', 'Still checking.', i + 1)),
    { ...said('reply', 'user', 'Use the green one.', 151), runId: 'choice' },
    { ...said('end', 'assistant', 'I used green.', 152), runId: 'choice' },
  ];
  local.hold(listed('price', 'Colour'), messages, [{ id: 'choice', userMessageId: 'reply', status: 'completed', startedAt: at(151), completedAt: at(152) }]);
  const page = await messagesForReading({ ...loadConfig(), ...local.config }, 'price', 'ask', 24);
  expect(page?.messages.map(({ id }) => id)).toContain('reply');
  expect(page?.messages.at(-1)?.id).toBe('end');
});

it('uses the same evidence locally and over a link in 400 messages and 60,000 characters', async () => {
  const local = ownHistory();
  const proof = 'The yearly price was sent to Dana.';
  const messages = [said('ask', 'assistant', 'Send Dana the yearly price.', 0),
    ...Array.from({ length: 400 }, (_, i) => said('m' + i, 'assistant',
      (i === 41 ? proof : 'Nothing changed.').padEnd(150, ' The shops are open.'), i + 1))];
  local.hold(listed('price', 'Price'), messages);
  const linked = new Conversation({
    newest: async () => ({ messages: messages.slice(-24), runs: [], runtimeRequests: [] }),
    part: async () => ({ cursor: null, entries: messages.map(({ id, role, text, createdAt, createdBy }, ordinal) => ({
      messageId: id, type: role + '_message', threadId: 'price', text, createdBy, startedAt: createdAt, updatedAt: createdAt, ordinal,
    })) }),
  });
  for (const from of ['local', 'linked']) {
    const start = performance.now();
    const page = await (from === 'local' ? messagesForReading({ ...loadConfig(), ...local.config }, 'price', 'ask', 24) : linked.forReading(24, 'ask'));
    const question = askQuestion(page!.messages.map(({ id, text, createdAt }) => ({ id, text, at: createdAt, by: 'agent' })), 'ask')!;
    expect(question.prompt).toContain(proof);
    expect(question.messages.length).toBeGreaterThan(100);
    expect(question.messages.reduce((n, m) => n + m.sent.text.length, 0)).toBeLessThanOrEqual(20_000);
    console.info(from, '400 messages', Math.round(performance.now() - start), 'ms', question.messages.length, 'selected', question.prompt.length, 'characters');
  }
});

it.each(['reply', null])('keeps a command reply and its run past checks with receipt ID %s', async (messageId) => {
  const local = ownHistory();
  const text = 'Use the green one.';
  const cli = { ...said('reply', 'user', text, 2), createdBy: 'agent', runId: 'choice' };
  local.hold(listed('price', 'Colour'), [
    said('ask', 'assistant', 'Which colour?', 0),
    { ...cli, id: 'another-thread', senderThreadId: 'other', createdAt: at(1) },
    cli, { ...said('end', 'assistant', 'I used green.', 3), runId: 'choice' },
    ...history().slice(4, 49),
    { ...cli, id: 'echo', createdAt: at(50) },
  ]);
  const page = await messagesForReading({ ...loadConfig(), ...local.config }, 'price', 'ask', 24,
    [{ messageId, messageHash: hashReplyText(text), createdAtMs: Date.parse(at(1)) }]);
  expect(page?.messages.slice(0, 4).map(({ id }) => id)).toEqual(['ask', 'another-thread', 'reply', 'end']);
  expect(page?.messages.at(-1)?.id).toBe('echo');
  expect(page?.messages.filter((m) => m.sentByOperator).map(({ id }) => id)).toEqual(['reply']);
});

it.each(['reply', null])('hides a command reply to an earlier password request with receipt ID %s', async (messageId) => {
  const local = ownHistory();
  const path = database();
  const store = new Store(path);
  const text = 'It is cedar and clover.';
  store.recordDispatchedReply('shop', null, hashReplyText(text), at(41), messageId, null);
  store.close();
  local.hold(listed('shop', 'Shop', { updatedAt: at(44), latestUserMessageAt: at(42) }), [
    said('password', 'assistant', 'What is the password of the shop?', 0),
    ...history().slice(3, 43),
    { ...said('reply', 'user', text, 42), createdBy: 'agent' },
    said('thanks', 'assistant', 'Thank you, I am in.', 43),
    said('ask', 'assistant', NEEDS('Which colour gets the sign, red or blue?'), 44),
  ]);
  const plan = askPlan();
  const d = await dusk(null, path, local.config, undefined, { readAsk: plan.readAsk });
  await later();
  await d.sync.syncNow(true);
  for (let i = 0; i < 15 && !plan.asked.length; i++) await later();
  const prompt = plan.asked.at(-1)?.question.prompt;
  expect(prompt).toContain('Which colour');
  expect(prompt).not.toContain('cedar');
}, 30_000);
