import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workstreamsAnswerSchema } from '@dusk/shared/schemas';
import { afterEach, expect, it, vi } from 'vitest';
import { personToday } from '../../person-time.js';
import { anotherMachine, cleanup, cleanUp, DONE, dusk, listed, NEEDS, said } from '../../__tests__/fixtures/linked-machine.js';

afterEach(cleanUp);

/** The day of a moment on the person's clock, as this server knows it. */
const personDay = (iso: string) => personToday(new Date(iso));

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

it('says when the person is needed next, also after they put the question off, and in that workstream alone', async () => {
  const t3 = await anotherMachine();
  t3.hold(listed('checkout', 'Northwind: Checkout'), [said('u1', 'user', 'Pick one', 0), said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
  t3.hold(listed('returns', 'Northwind: Returns'), [said('u2', 'user', 'Check them', 0), said('done', 'assistant', DONE, 1)]);
  const inbox = await dusk(t3);
  await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['checkout', 'returns'], ['checkout']]), { timeout: 5000 });
  await inbox.call('POST', '/workstreams/find');
  const list = async () => workstreamsAnswerSchema.strict().parse((await inbox.call('GET', '/workstreams')).body);
  await vi.waitFor(async () => expect((await list()).finding.state).toBe('done'), { timeout: 5000 });
  const next = async () => {
    const { groups: [group], workstreams } = await list();
    const [checkout, returns] = ['Checkout', 'Returns'].map((name) => workstreams.find((one) => one.name === name)!);
    expect([group.nextNeeded, returns.nextNeeded]).toEqual([null, null]);
    return [checkout.standing, checkout.asks, checkout.nextNeeded];
  };
  const card = (await inbox.board())['Northwind: Checkout'].id;
  const need = { what: 'pick a colour', card, about: null, url: null };
  expect(await next()).toEqual(['needs_you', 1, { ...need, now: true, day: null, at: null, is: 'by' }]);

  const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const sets = (to: object) => inbox.call('POST', `/cards/${encodeURIComponent(card)}/status`, to);
  expect((await sets({ status: 'snoozed', snoozedUntil: until })).status).toBe(200);
  // It stands as it does without that question: something happened there a moment ago.
  expect(await next()).toEqual(['moving', 0, { ...need, now: false, day: personDay(until), at: until, is: 'from' }]);
  expect((await sets({ status: 'open' })).status).toBe(200);
  expect(await next()).toEqual(['needs_you', 1, { ...need, now: true, day: null, at: null, is: 'by' }]);
}, 20_000);

/** The folder of the T3 on this computer, with one plan. Its program puts all that it is asked about into one workstream, and keeps the questions. */
function t3Folder(profile: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-sorter-'));
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const [binaryPath, log] = [path.join(root, 'plan.cjs'), path.join(root, 'questions')];
  fs.mkdirSync(path.join(root, 'home'));
  fs.mkdirSync(log);
  fs.writeFileSync(path.join(root, 'environment-id'), profile);
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ providerInstances: { studio: { driver: 'claudeAgent', displayName: 'Studio Max', config: { homePath: path.join(root, 'home'), binaryPath } } } }));
  fs.writeFileSync(binaryPath, `#!${process.execPath}
    const fs = require('node:fs');
    const question = fs.readFileSync(0, 'utf8');
    fs.writeFileSync(${JSON.stringify(log)} + '/' + fs.readdirSync(${JSON.stringify(log)}).length, question);
    const { list } = JSON.parse(question.slice(question.lastIndexOf('\\n') + 1));
    process.stdout.write(JSON.stringify({ structured_output: { groups: [], workstreams: [{ name: 'Online shop', group: list[0].group, has: list.map(({ id }) => id) }] } }));`, { mode: 0o700 });
  return { root, questions: () => fs.readdirSync(log).map((name) => fs.readFileSync(path.join(log, name), 'utf8')) };
}

it('sorts with the plan that the person picked as soon as they agree, and holds that over a restart without asking again', async () => {
  const t3 = await anotherMachine();
  t3.hold(listed('checkout', 'Northwind: Checkout'), [said('u1', 'user', 'Take the blue button', 0)]);
  t3.hold(listed('returns', 'Northwind: Returns'), [said('u2', 'user', 'Check them', 0)]);
  const { root, questions } = t3Folder(t3.id);
  const inbox = await dusk(t3, undefined, { t3DataDir: root });
  await vi.waitFor(async () => expect(await inbox.threads()).toEqual(['checkout', 'returns']), { timeout: 5000 });
  const list = async (of = inbox) => workstreamsAnswerSchema.strict().parse((await of.call('GET', '/workstreams')).body);
  await inbox.call('POST', '/workstreams/find');
  await vi.waitFor(async () => expect((await list()).finding.state).toBe('done'), { timeout: 5000 });
  const before = await list();
  expect([before.workstreams.map(({ name }) => name), before.finding]).toMatchObject([['Checkout', 'Returns'], { by: 'rules', reason: 'no_plan', note: 'No plan is picked to sort your work.' }]);
  expect(questions()).toEqual([]);

  expect((await inbox.call('PATCH', '/automation/settings', { provider: 'studio', model: 'm', effort: null, profile: t3.id, sorting: true })).status).toBe(200);
  await vi.waitFor(async () => expect((await list()).finding).toMatchObject({ state: 'done', by: 'plan', plan: 'Studio Max', reason: null, note: null }), { timeout: 10_000 });
  const { groups, workstreams, unsorted } = await list();
  expect([groups.map(({ name }) => name), workstreams.map(({ name, namedBy, counts }) => [name, namedBy, counts.threads]), unsorted]).toEqual([['Northwind'], [['Online shop', 'plan', 2]], 0]);
  expect(questions()).toHaveLength(1);
  const payload = questions()[0].slice(questions()[0].lastIndexOf('\n') + 1);
  expect(payload).toContain('"T1":"Checkout"');
  expect(payload).not.toMatch(/Northwind/i);
  expect(questions()[0]).not.toMatch(/blue button|Check them|github\.com|\/work\/|run:/);

  await inbox.close();
  const again = await dusk(null, inbox.dbPath, { t3DataDir: root });
  expect(await list(again)).toMatchObject({ groups, workstreams, finding: { state: 'done', by: 'plan', plan: 'Studio Max' } });
  expect(questions()).toHaveLength(1);
}, 30_000);
