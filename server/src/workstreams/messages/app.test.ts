import { workMessagesAnswerSchema, workstreamsAnswerSchema } from '@dusk/shared/schemas';
import { afterEach, expect, it, vi } from 'vitest';
import { anotherMachine, at, cleanUp, DONE, dusk, listed, said } from '../../__tests__/fixtures/linked-machine.js';
import { planFolder } from '../../__tests__/fixtures/plan-folder.js';
import type { CommsItem } from '../../types.js';

afterEach(cleanUp);

const PULL = 'https://github.com/northwind/website/pull/7';
const SAYS = `Is ${PULL} ready? The courier waits downstairs.`;
const chat: CommsItem = {
  id: 'comm_theo', workspace: 'work', channel: 'Slack', direction: 'inbound', state: 'waiting', contact: 'Theo Nakamura', subject: 'Theo Nakamura', conversationKey: 'D1', preview: SAYS, fullText: SAYS,
  messages: [{ id: 'm1', sender: 'Theo Nakamura', isOperator: false, sentAt: at(3), text: SAYS }], sourceFile: 'theo.md', threadId: null, threadLink: null, createdAt: at(3), updatedAt: at(3),
};

it('has what somebody said of the work on a linked machine, also after a restart without that machine, and tells no phone and no plan of it', async () => {
  const t3 = await anotherMachine();
  t3.hold(listed('returns', 'Northwind: Returns', { pullRequests: [{ host: 'github.com', repository: 'northwind/website', number: 7, url: PULL, snapshot: { state: 'open', title: 'Return policy page' } }] }), [said('u1', 'user', 'Write it', 0), said('done', 'assistant', DONE, 1)]);
  const { root, questions } = planFolder(t3.id);
  const inbox = await dusk(t3, undefined, { t3DataDir: root });
  await vi.waitFor(async () => expect(await inbox.threads()).toEqual(['returns']), { timeout: 5000 });
  inbox.store.upsertCommsItem(chat);
  expect((await inbox.call('PATCH', '/automation/settings', { provider: 'studio', model: 'm', effort: null, profile: t3.id, sorting: true })).status).toBe(200);
  await inbox.call('POST', '/workstreams/find');
  const list = async (of = inbox) => workstreamsAnswerSchema.strict().parse((await of.call('GET', '/workstreams')).body);
  await vi.waitFor(async () => expect((await list()).finding).toMatchObject({ state: 'done', by: 'plan' }), { timeout: 10_000 });
  const { workstreams: [{ id }] } = await list();
  const log = async (of = inbox) => workMessagesAnswerSchema.strict().parse((await of.call('GET', `/workstreams/${id}/messages`)).body);
  // No window is open, and nobody asked for it.
  await vi.waitFor(async () => expect((await log()).messages).toHaveLength(1), { timeout: 10_000 });
  const before = await log();
  expect(before).toMatchObject({ messages: [{ about: `pull:${PULL}`, person: 'Theo Nakamura', text: SAYS, link: 'certain', conversation: 'comm_theo' }], matters: [{ title: 'Return policy page', ref: '#7' }] });
  expect(questions().length).toBeGreaterThan(0);
  expect(questions().join()).not.toMatch(/courier|Nakamura/);
  expect(inbox.alerts).toEqual([]);

  await inbox.close();
  const again = await dusk(null, inbox.dbPath, { t3DataDir: root });
  expect(await log(again)).toEqual(before);
}, 40_000);
