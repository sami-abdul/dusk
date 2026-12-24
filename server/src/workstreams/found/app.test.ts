import { workstreamsAnswerSchema } from '@dusk/shared/schemas';
import { afterEach, expect, it, vi } from 'vitest';
import { anotherMachine, cleanUp, DONE, dusk, listed, NEEDS, said } from '../../__tests__/fixtures/linked-machine.js';

afterEach(cleanUp);

it('finds the work on a linked machine, with what is asked there, and has it after a restart without that machine', async () => {
  const t3 = await anotherMachine();
  t3.hold(listed('checkout', 'Northwind: Checkout'), [said('u1', 'user', 'Pick one', 0), said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
  t3.hold(listed('returns', 'Northwind: Returns'), [said('u2', 'user', 'Check them', 0), said('done', 'assistant', DONE, 1)]);
  t3.hold(listed('labels', 'Print the labels', { createdBy: 'agent', creationSource: 'mcp', lineage: { parentThreadId: 'returns', relationshipToParent: 'subagent', rootThreadId: 'returns' } }));
  const inbox = await dusk(t3);
  await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['checkout', 'returns'], ['checkout']]), { timeout: 5000 });
  const list = async (of = inbox) => workstreamsAnswerSchema.strict().parse((await of.call('GET', '/workstreams')).body);
  expect((await list()).finding.state).toBe('never');

  expect((await inbox.call('POST', '/workstreams/find')).body.finding.state).toBe('reading');
  await vi.waitFor(async () => expect((await list()).finding.state).toBe('done'), { timeout: 5000 });
  const { groups, workstreams } = await list();
  const checkout = workstreams.find(({ name }) => name === 'Checkout')!;
  expect([groups.map(({ name }) => name), workstreams.map(({ name, groupId }) => [name, groupId === groups[0].id])]).toEqual([['Northwind'], [['Checkout', true], ['Returns', true]]]);
  expect(checkout).toMatchObject({ standing: 'needs_you', status: 'One question waits for you.', asks: 1, askCards: [(await inbox.board())['Northwind: Checkout'].id] });
  expect((await inbox.call('GET', `/workstreams/${checkout.id}`)).body).toMatchObject({ name: 'Checkout', tasks: [], pullRequests: [] });

  await inbox.close();
  // Nothing has been read from it yet at this moment.
  const again = await dusk(null, inbox.dbPath);
  const after = await list(again);
  expect(after.workstreams.map(({ id, name, groupId }) => [id, name, groupId])).toEqual(workstreams.map(({ id, name, groupId }) => [id, name, groupId]));
  expect([after.groups.map(({ id }) => id), after.finding.state]).toEqual([groups.map(({ id }) => id), 'done']);
}, 20_000);
