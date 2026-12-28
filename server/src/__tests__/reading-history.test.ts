import { afterEach, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { getThreadTimelineMessagesWithMeta, messagesForReading } from '../collectors/t3.js';
import { Conversation } from '../t3-host/conversation.js';
import { at, cleanUp, listed, ownHistory, said } from './fixtures/linked-machine.js';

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
  expect(page!.messages.length).toBeLessThan(30);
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

it('marks replies whose earlier request fell between local pages', async () => {
  const local = ownHistory();
  local.hold(listed('price', 'Yearly price'), [
    said('ask', 'assistant', 'Check the credit.', 0),
    said('first', 'user', 'Green for the menu.', 1),
    said('access', 'assistant', 'Which key opens the vault?', 2),
    ...Array.from({ length: 40 }, (_, i) => said('run-' + i, 'assistant', 'All green.', i + 3)),
    said('last', 'user', 'Use cedar and clover.', 43),
  ]);
  const page = await messagesForReading({ ...loadConfig(), ...local.config }, 'price', 'ask', 24);
  expect(page?.unknownPrevious).toEqual(new Set(['last']));
});
