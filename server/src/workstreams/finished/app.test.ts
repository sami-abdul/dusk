import { randomUUID } from 'node:crypto';
import { workstreamsAnswerSchema } from '@dusk/shared/schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anotherMachine, at, cleanUp, DONE, dusk, listed, said, type Machine, type Said } from '../../__tests__/fixtures/linked-machine.js';

/* Finished work over the whole of Dusk, from what a linked T3 says to what the page gets, and back to the agent. */

afterEach(cleanUp);

const FASTER = `The start page loads twice as fast now.\n\n${DONE}`;
const run = (n: number, minute: number) => ({ id: `run-${n}`, status: 'completed', startedAt: at(minute), completedAt: at(minute + 5), userMessageId: `order-${n}` });
/** What the person ordered in the run that began in this minute, and what the agent said at its end. */
const piece = (n: number, minute: number, report: string): Said[] => [
  { ...said(`order-${n}`, 'user', 'Go on', minute), runId: `run-${n}` }, { ...said(`report-${n}`, 'assistant', report, minute + 5), runId: `run-${n}` },
];
const files = (n: number) => ({ runId: `run-${n}`, status: 'ready', files: [{ path: 'start.tsx' }] });
/** The agent of this thread finished what the person ordered. Nothing is sent. */
function holdDone(t3: Machine, id: string, title: string, extra: object = {}) {
  const row = listed(id, title, { latestRunId: 'run-1', latestRunCompletedAt: at(5), updatedAt: at(5), ...extra });
  t3.hold(row, piece(1, 0, FASTER));
  t3.state.runs.set(id, [run(1, 0)]);
  t3.state.checkpoints.set(id, [files(1)]);
  return row;
}

async function start(hold: (t3: Machine) => void = (t3) => { holdDone(t3, 'shop', 'Northwind: Shop'); }) {
  const t3 = await anotherMachine();
  // A second thread of the same client, so that each is called without the client's name.
  t3.hold(listed('returns', 'Northwind: Returns'), [said('check', 'user', 'Check them', 0)]);
  hold(t3);
  const inbox = await dusk(t3);
  await vi.waitFor(async () => expect(await inbox.threads()).toEqual(['returns', 'shop']), { timeout: 5000 });
  const list = async (of = inbox) => workstreamsAnswerSchema.strict().parse((await of.call('GET', '/workstreams')).body);
  const row = async (name = 'Shop', of = inbox) => (await list(of)).workstreams.find((one) => one.name === name)!;
  await inbox.call('POST', '/workstreams/find');
  await vi.waitFor(async () => expect((await list()).finding.state).toBe('done'), { timeout: 5000 });
  const isDone = () => vi.waitFor(async () => {
    const shop = await row();
    expect(shop.finished).toHaveLength(1);
    return shop;
  }, { timeout: 5000 });
  const reply = (id: string, message: string, more: object = {}) => inbox.call('POST', `/workstreams/finished/${id}/reply`, { message, clientRequestId: randomUUID(), ...more });
  const count = async () => (await inbox.call('GET', '/snapshot')).body.workDone;
  return { t3, inbox, list, row, isDone, reply, count };
}

describe('finished work on a linked machine', () => {
  it('makes its workstream Done, until the person says that it looks good, also over a restart', async () => {
    const { t3, inbox, row, isDone, count } = await start((machine) => {
      holdDone(machine, 'shop', 'Northwind: Shop');
      // It works for the agent of the shop, and reports to that one.
      holdDone(machine, 'labels', 'Print the labels', { createdBy: 'agent', creationSource: 'mcp', lineage: { parentThreadId: 'shop', relationshipToParent: 'subagent', rootThreadId: 'shop' } });
    });
    const shop = await isDone();
    expect(shop).toMatchObject({ standing: 'done', status: 'The start page loads twice as fast now.' });
    const [{ id, ...work }] = shop.finished;
    expect(work).toEqual({ threadId: '@studio/shop', thread: 'Northwind: Shop', link: 't3-thread://v2/studio/shop', machine: 'Studio',
      what: 'The start page loads twice as fast now.', look: null, url: null, at: at(5), by: 'rule' });
    expect((await inbox.call('GET', `/workstreams/${shop.id}`)).body.finished).toEqual([{ id, ...work, report: FASTER }]);
    await vi.waitFor(async () => expect(await count()).toBe(1), { timeout: 5000 });
    expect(t3.state.reads).not.toContain('labels');

    const { undo } = (await inbox.call('POST', `/workstreams/finished/${id}/seen`)).body;
    expect([(await row()).standing, await count()]).toEqual(['quiet', 0]);
    await inbox.call('POST', '/workstreams/undo', { undo });
    expect([(await row()).standing, await count()]).toEqual(['done', 1]);
    await inbox.call('POST', `/workstreams/finished/${id}/seen`);
    // Nobody hears of any of it but Dusk.
    expect(t3.state.commands).toEqual([]);
    await inbox.close();
    const again = await dusk(null, inbox.dbPath);
    expect(await row('Shop', again)).toMatchObject({ standing: 'quiet', finished: [] });
  }, 30_000);

  it('shows as soon as the agent says so, and gives way as soon as the person writes there', async () => {
    const { t3, row, isDone } = await start((machine) => machine.hold(listed('shop', 'Northwind: Shop'), [said('order-1', 'user', 'Go on', 0)]));
    expect(await row()).toMatchObject({ finished: [] });
    t3.send(t3.updated(holdDone(t3, 'shop', 'Northwind: Shop')));
    await isDone();
    const next = { ...said('order-2', 'user', 'Now the menu', 6), runId: 'run-2' };
    t3.hold(listed('shop', 'Northwind: Shop', { status: 'running', activeRunId: 'run-2', latestRunId: 'run-2', latestUserMessageAt: at(6), latestUserAuthoredMessageAt: at(6), updatedAt: at(6) }), [...piece(1, 0, FASTER), next]);
    t3.state.runs.set('shop', [run(1, 0), { id: 'run-2', status: 'running', startedAt: at(6), userMessageId: 'order-2' }]);
    t3.send(t3.updated(t3.rows.get('shop')!));
    await vi.waitFor(async () => expect(await row()).toMatchObject({ standing: 'moving', stages: { running: 1 }, finished: [] }), { timeout: 5000 });
  }, 30_000);
});

describe('"Say what to change"', () => {
  it('goes to the thread once, and the piece is over', async () => {
    const { t3, inbox, row, isDone, reply, count } = await start();
    const shop = await isDone();
    const [{ id }] = shop.finished;
    const clientRequestId = randomUUID();
    const sent = await reply(id, 'Make it blue, please.', { clientRequestId });
    expect(sent).toMatchObject({ status: 200, body: { ok: true, dispatchedMessage: 'Make it blue, please.', messageId: t3.state.commands[0].messageId } });
    // The page never heard that, and sends the same again.
    expect((await reply(id, 'Make it blue, please.', { clientRequestId })).status).toBe(200);
    expect(t3.state.answers).toEqual(['shop: Make it blue, please.']);
    expect([await row(), await count()]).toMatchObject([{ finished: [] }, 0]);
    expect((await inbox.call('GET', `/workstreams/${shop.id}`)).body.finishedBefore).toMatchObject([{ id }]);
    // Nor does the agent get it twice once its machine is gone, and the page still hears that it has it.
    expect((await inbox.call('DELETE', '/environments/studio')).status).toBe(200);
    expect(await reply(id, 'Make it blue, please.', { clientRequestId })).toMatchObject({ status: 200, body: { ok: true, dispatchedMessage: 'Make it blue, please.' } });
    expect(t3.state.answers).toHaveLength(1);
    const audit = inbox.store.db.prepare(`SELECT target_type AS type, target_id AS target, summary, detail FROM audit_log WHERE action = 't3_reply'`).all();
    expect(audit).toEqual([{ type: 'thread', target: '@studio/shop', summary: expect.stringContaining('Northwind: Shop'), detail: 'Make it blue, please.' }]);
  }, 30_000);

  it('is not sent twice when nobody heard whether it arrived', async () => {
    const { t3, inbox, row, isDone, reply } = await start();
    const [{ id }] = (await isDone()).finished;
    const clientRequestId = randomUUID();
    t3.state.says = null;
    expect(await reply(id, 'Make it blue, please.', { clientRequestId })).toMatchObject({ status: 503, body: { mayHaveArrived: true } });
    expect((await row()).finished).toHaveLength(1);
    // It did, and the finished work itself has gone meanwhile.
    const [{ messageId }] = t3.state.commands;
    t3.hold(t3.rows.get('shop')!, [...t3.messages.get('shop')!, { ...said(messageId, 'user', 'Make it blue, please.', 6), runId: 'run-2' }]);
    inbox.store.db.exec('DELETE FROM work_finished');
    t3.state.says = Promise.resolve();
    await vi.waitFor(async () => expect((await reply(id, 'Make it blue, please.', { clientRequestId })).status).toBe(200), { timeout: 10_000 });
    expect(t3.state.answers).toHaveLength(1);
    expect((await row()).finished).toEqual([]);
    expect(inbox.store.db.prepare(`SELECT target_id AS target, summary FROM audit_log WHERE action = 't3_reply'`).all()).toEqual([{ target: '@studio/shop', summary: 'Replied to a thread' }]);
  }, 30_000);

  it('goes out once when two devices send it, and not at all for work that the person wrote about in T3', async () => {
    const { t3, isDone, reply } = await start();
    const [{ id }] = (await isDone()).finished;
    expect((await reply(id, 'Make it blue, please.')).status).toBe(200);
    // The computer still shows it, and sends the same words under a name of its own.
    const wrote = (messageId: string) => t3.hold(t3.rows.get('shop')!, [...piece(1, 0, FASTER), { ...said(messageId, 'user', 'Make it blue, please.', 6), runId: 'run-2' }]);
    wrote(t3.state.commands[0].messageId);
    const refused = { status: 409, body: { error: 'You have written there since. Nothing was sent.', dispatchFailedBeforeDelivery: true } };
    expect(await reply(id, 'Make it blue, please.')).toMatchObject(refused);
    wrote('written-in-t3');
    expect(await reply(id, 'Make it red, please.')).toMatchObject(refused);
    expect(t3.state.answers).toEqual(['shop: Make it blue, please.']);
  }, 30_000);

  it('is refused in words when the agent has finished something newer, and that is there to look at', async () => {
    const { t3, row, isDone, reply } = await start();
    const [{ id }] = (await isDone()).finished;
    t3.hold(listed('shop', 'Northwind: Shop', { latestRunId: 'run-2', latestUserMessageAt: at(10), latestUserAuthoredMessageAt: at(10), updatedAt: at(15) }),
      [...piece(1, 0, FASTER), ...piece(2, 10, `The menu is tidy now.\n\n${DONE}`)]);
    t3.state.runs.set('shop', [run(1, 0), run(2, 10)]);
    t3.state.checkpoints.set('shop', [files(1), files(2)]);
    t3.send(t3.updated(t3.rows.get('shop')!));
    await vi.waitFor(async () => expect((await row()).status).toBe('The menu is tidy now.'), { timeout: 5000 });
    expect(await reply(id, 'Make it blue, please.')).toMatchObject({ status: 409, body: { error: expect.stringContaining('finished something newer'), dispatchFailedBeforeDelivery: true } });
    expect(t3.state.answers).toEqual([]);
    expect((await row()).finished).toHaveLength(1);
  }, 30_000);

  it('is refused as well while T3 has yet to look at what the agent did last', async () => {
    const { t3, row, isDone, reply } = await start();
    const [{ id }] = (await isDone()).finished;
    // Another agent wrote there, and nobody knows yet whether anything came of it.
    const [theirs, report] = piece(2, 10, `The menu is tidy now.\n\n${DONE}`);
    t3.hold(listed('shop', 'Northwind: Shop', { latestRunId: 'run-2', updatedAt: at(15) }), [...piece(1, 0, FASTER), { ...theirs, createdBy: 'agent', senderThreadId: 'returns' }, report]);
    t3.state.runs.set('shop', [run(1, 0), { ...run(2, 10), completedAt: new Date().toISOString() }]);
    expect(await reply(id, 'Make it blue, please.')).toMatchObject({ status: 409, body: { error: expect.stringContaining('finished something newer'), dispatchFailedBeforeDelivery: true } });
    expect([t3.state.answers, (await row()).finished]).toMatchObject([[], [{ id }]]);
  }, 30_000);

  it('waits until a question of T3 in the same thread is answered, which no message does', async () => {
    const { t3, inbox, row, isDone, reply } = await start((machine) => {
      const shop = holdDone(machine, 'shop', 'Northwind: Shop');
      machine.asks(shop, [{ id: 'q1', header: 'Colour', question: 'Which colour?', options: [{ label: 'Blue' }, { label: 'Red' }] }], { createdAt: at(2), responseCapability: { type: 'message' } });
    });
    const shop = await isDone();
    expect(shop).toMatchObject({ standing: 'needs_you', asks: 1 });
    const [clientRequestId, [{ id }]] = [randomUUID(), shop.finished];
    expect(await reply(id, 'Make it blue, please.', { clientRequestId })).toMatchObject({ status: 409, body: { error: expect.stringContaining('waits for your answer to something else there first') } });
    expect(t3.state.answers).toEqual([]);
    t3.closes('shop', 'request-shop', { status: 'cancelled' });
    await vi.waitFor(async () => expect((await row()).standing).toBe('done'), { timeout: 5000 });
    expect((await inbox.board())['Northwind: Shop'].status).toBe('done');
    expect((await reply(id, 'Make it blue, please.', { clientRequestId })).status).toBe(200);
    expect(t3.state.answers).toEqual(['shop: Make it blue, please.']);
  }, 30_000);

  it('goes nowhere with a file for another computer, with a machine that is gone, or for work that nobody knows', async () => {
    const { t3, inbox, isDone, reply } = await start();
    const [{ id }] = (await isDone()).finished;
    expect(await reply(id, 'Like this.', { attachments: [{ name: 'a.png', path: '/uploads/a.png', type: 'image/png', size: 3 }] }))
      .toMatchObject({ status: 409, body: { error: 'Files stay on this computer. Send your answer to Studio without them.' } });
    expect((await inbox.call('DELETE', '/environments/studio')).status).toBe(200);
    for (const gone of [id, 'done_unknown']) expect(await reply(gone, 'Make it blue, please.')).toMatchObject({ status: 404, body: { error: expect.stringContaining('no longer here') } });
    expect(t3.state.answers).toEqual([]);
  }, 30_000);
});
