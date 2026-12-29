import { randomUUID } from 'node:crypto';
import type { MaintenanceAnswer, MaintenanceChat, MaintenanceThing } from '@dusk/shared';
import { siblingVersion, type ApprovalAnswer, type ApprovalNow } from '@dusk/shared/t3-approvals';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import webpush from 'web-push';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import * as dispatch from '../actions/t3-dispatch.js';
import type { Reading } from '../maintenance/question.js';
import { T3McpClient } from '../services/t3-mcp.js';
import { T3_ASKS } from '../t3-host/adapter.js';
import { approvalNow, approvalOf, resolvedApprovalKind } from '../t3-host/approvals.js';
import { EnvironmentAskStore } from '../t3-host/asks.js';
import { linkedSource } from '../t3-host/linked-source.js';
import type { InboxCard } from '../types.js';
import { askPlan } from './fixtures/asks.js';
import {
  anotherMachine, at, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said, signUp, WISH, type Machine, type Pending,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

/** What the agent wants to run. It stands nowhere but in T3, and on the page of a person who looks. */
const COMMAND = 'pnpm --filter website build';
const START = [said('header-start', 'user', 'Please begin.', 0)];
const NO: ApprovalAnswer = { decision: 'decline', feedback: 'Use the test folder.' };

/** A thread whose agent asks leave for something, and waits. */
const wants = (t3: Machine, change: object = {}, request: Partial<Pending> = {}) =>
  t3.asksLeave(listed('header', 'Website header'), { ...WISH, prompt: COMMAND, ...change }, request, START);
const card = async (d: Dusk) => (await d.board())['Website header'];
const url = (on: InboxCard) => `/cards/${encodeURIComponent(on.id)}/approval`;
/** Waits until the thread has a card that knows which words its agent used. */
const shown = (d: Dusk, timeout = 5000) => vi.waitFor(async () => {
  const found = await card(d);
  expect(approvalOf(found)?.version).toBeTruthy();
  return found;
}, { timeout });
/** What a page reads when a person looks at the card. */
const read = async (d: Dusk, on: InboxCard) => (await d.call('GET', url(on))).body as ApprovalNow;
/** Presses a button on the card, as a page does that shows what T3 has now, or had at `mark`. */
async function press(d: Dusk, on: InboxCard, answer: ApprovalAnswer, mark?: string) {
  const { status, body } = await d.call('POST', url(on), { requestId: approvalOf(on)!.requestId, mark: mark ?? (await read(d, on)).approval!.mark, ...answer });
  return { status, error: body.error as string | undefined, mayHaveArrived: body.mayHaveArrived as boolean | undefined };
}
const is = (d: Dusk, status: string) => vi.waitFor(async () => {
  const found = await card(d);
  expect(found.status).toBe(status);
  return found;
}, { timeout: 8000 });
/** Waits until the card is closed, and returns why. */
const closed = async (d: Dusk) => (await is(d, 'done')).resolutionNote;
const online = (d: Dusk) => vi.waitFor(async () => expect((await d.feed()).environments[0].status).toBe('online'), { timeout: 8000 });
const closeByHand = (d: Dusk, on: InboxCard) => d.call('POST', `/cards/${encodeURIComponent(on.id)}/status`, { status: 'done' });
/** Everything in the database. */
const stored = (d: Dusk) => JSON.stringify((d.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
  .map(({ name }) => d.store.db.prepare(`SELECT * FROM "${name}"`).all()));
/** All that goes to a page by itself, and to a phone. */
const toldPages = async (d: Dusk) => JSON.stringify([(await d.call('GET', '/snapshot')).body, await d.feed(),
  vi.mocked(webpush.sendNotification).mock.calls.map(([, payload]) => String(payload))]);
/** What T3 was told, without the IDs of the commands. */
const told = (t3: Machine) => t3.state.responds.map(({ commandId: _, type: _type, threadId, requestId, ...answer }) => [threadId, requestId, answer]);

describe('An approval that T3 waits on, over the link', () => {
  it('has a card and an alert that name the kind of it, and keeps nothing of what the agent wrote', async () => {
    const t3 = await anotherMachine();
    wants(t3, { reason: 'The page needs its files.' });
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found).toMatchObject({ kind: 'auth_grant', priority: 'high', status: 'open', title: 'Website header: Wants to run a command',
      summary: 'Wants to run a command', body: 'Wants to run a command', recommendedDefault: null, items: [] });
    expect(found.deadline ?? null).toBeNull();
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    expect(await read(d, found)).toMatchObject({ approval: { words: COMMAND } });
    expect(await press(d, found, NO)).toMatchObject({ status: 200 });
    await later();
    for (const words of [COMMAND, 'needs its files']) expect(stored(d) + await toldPages(d)).not.toContain(words);
    // What the person wrote is a message of the thread by now, which the page shows as any other.
    expect(stored(d)).not.toContain('test folder');
  });

  it.each([
    ['command', 'Wants to run a command'], ['file-read', 'Wants to read a file'], ['file-change', 'Wants to change files'],
    ['mcp-elicitation', 'Asks for your permission'], ['permission', 'Wants more access'],
  ])('says what kind it is for T3\'s %s', async (requestKind, line) => {
    const t3 = await anotherMachine();
    wants(t3, { requestKind });
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found.summary).toBe(line);
    expect((await read(d, found)).approval).toMatchObject({ kind: requestKind, words: COMMAND });
  });

  it('shows all that T3 has of it, letter by letter, and what T3 offers', async () => {
    const t3 = await anotherMachine();
    const words = `  ${COMMAND} \u202e\n\n  && echo done\t`;
    const pushHooks = { branch: 'main', files: ['.hooks/pre-push'], commands: [{ name: 'check', command: 'pnpm test' }] };
    wants(t3, { title: 'Files of the page', prompt: words, reason: ' The page needs its files. ', appName: 'Files', fullAccessOverride: 'ask_rule', pushHooks, options: [
      { decision: 'cancel', label: 'Cancel' }, { decision: 'decline', label: 'Deny' }, { decision: 'acceptAlways', label: 'Always allow', scope: 'project' },
      { decision: 'acceptForSession', label: 'Allow every read request this session', warning: 'Other files too.' }, { decision: 'accept', label: 'Run it' }] });
    const d = await dusk(t3);
    const found = await shown(d);
    const answer = await d.app.inject(`/api${url(found)}`);
    expect(answer.headers['cache-control']).toBe('private, no-store');
    expect(answer.json()).toEqual({ kept: null, tried: null, approval: {
      requestId: 'request-header', mark: expect.stringMatching(/^[a-f0-9]{64}$/), kind: 'command', title: 'Files of the page', called: null, tool: null, words,
      fields: [], change: null, reason: ' The page needs its files. ', app: 'Files',
      hooks: pushHooks, despite: 'ask_rule', folder: '/work/website', takesReason: true, choices: [
        { decision: 'accept', label: 'Run it', warning: null },
        { decision: 'acceptForSession', label: 'Allow every read request this session', warning: 'Other files too.' },
        { decision: 'decline', label: null, warning: null }],
    } });
  });

  it.each<[string, ApprovalAnswer, string, string]>([
    ['allows it once', { decision: 'accept' }, 'allowed_in_dusk', 'This was already allowed.'],
    ['allows it for this session', { decision: 'acceptForSession' }, 'allowed_for_session_in_dusk', 'This was already allowed.'],
    ['declines it', { decision: 'decline' }, 'declined_in_dusk', 'This was already declined.'],
    ['declines it and says why', NO, 'declined_in_dusk', 'This was already declined.'],
  ])('%s with one press, and says so', async (_what, answer, note, again) => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    expect(await press(d, found, answer, mark)).toEqual({ status: 200, error: undefined, mayHaveArrived: undefined });
    expect(t3.state.responds).toEqual([{ type: 'runtime-request.respond', commandId: expect.any(String), threadId: 'header', requestId: 'request-header', ...answer }]);
    expect(await closed(d)).toBe(note);
    // What T3 says of it afterwards changes nothing.
    await later();
    await d.sync.syncNow(true);
    expect(await closed(d)).toBe(note);
    expect(await press(d, found, { decision: 'decline' }, mark)).toMatchObject({ status: 409, error: again });
    expect(t3.state.responds).toHaveLength(1);
    // The closed card still says what was asked, and offers nothing.
    expect(await read(d, found)).toMatchObject({ approval: { words: COMMAND }, kept: 'over', tried: null });
  });

  it('sends nothing that T3 does not offer', async () => {
    const t3 = await anotherMachine();
    wants(t3, { options: [{ decision: 'decline', label: 'Decline' }, { decision: 'accept', label: 'Approve' }] },
      { responseCapability: { type: 'live', providerSessionId: 'session-1' } });
    const d = await dusk(t3);
    const found = await shown(d);
    expect((await read(d, found)).approval).toMatchObject({ takesReason: false, choices: [{ decision: 'accept' }, { decision: 'decline' }] });
    const { mark } = (await read(d, found)).approval!;
    for (const answer of [{ decision: 'acceptForSession' }, NO]) {
      expect(await press(d, found, answer as ApprovalAnswer, mark)).toMatchObject({ status: 400, error: 'T3 does not offer this answer.' });
    }
    for (const answer of [{ decision: 'acceptAlways' }, { decision: 'cancel' }, { decision: 'accept', feedback: 'Fine.' }, { decision: 'decline', feedback: '  ' }, {}]) {
      expect(await press(d, found, answer as ApprovalAnswer, mark)).toMatchObject({ status: 400 });
    }
    expect(t3.state.responds).toEqual([]);
    expect((await card(d)).status).toBe('open');
  });

  it.each<[string, (t3: Machine) => void]>([
    ['the agent wants something else', (t3) => t3.changesLeave('header', { prompt: 'pnpm --filter website deploy' })],
    ['the agent calls it something else', (t3) => t3.changesLeave('header', { title: 'Files outside of the project' })],
    ['the agent gives another reason', (t3) => t3.changesLeave('header', { reason: 'Only this once.' })],
    ['a choice warns of something', (t3) => t3.changesLeave('header', { options: [{ decision: 'accept', label: 'Approve', warning: 'It deletes files.' }] })],
    ['the agent works in another folder', (t3) => { t3.state.sessions = [{ id: 'session-1', driver: 'claude', status: 'running', cwd: '/work/shop' }]; }],
  ])('sends nothing when %s by now, and takes an answer to that', async (_what, changes) => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const before = (await read(d, found)).approval!;
    changes(t3);
    const refused = { status: 409, error: 'The agent changed what it asks. Read it again, then answer.' };
    expect(await press(d, found, { decision: 'accept' }, before.mark)).toMatchObject(refused);
    expect(t3.state.responds).toEqual([]);
    // The card stays, and no second alert says so.
    await later();
    expect(await card(d)).toMatchObject({ id: found.id, status: 'open' });
    expect(d.alerts).toEqual([found.id]);
    const now = (await read(d, found)).approval!;
    expect(now.mark).not.toBe(before.mark);
    expect(await press(d, found, { decision: 'accept' }, before.mark)).toMatchObject(refused);
    expect(await press(d, found, { decision: 'accept' }, now.mark)).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('allowed_in_dusk');
  });

  it('never sends an answer to another request than the one on the screen', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    expect(await d.call('POST', url(found), { requestId: 'request-other', mark, decision: 'accept' })).toMatchObject({ status: 409 });
    // The thread waits on another one by now, in the very same words.
    t3.closes('header', 'request-header', { status: 'cancelled' });
    wants(t3, {}, { id: 'request-next' });
    t3.send(t3.updated(t3.rows.get('header')!));
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 409 });
    expect(t3.state.responds).toEqual([]);
  });

  it.each([
    ['allowed in T3', { decision: 'accept' }, 'allowed_in_t3', 'This was already allowed in T3.'],
    ['allowed for good in T3', { decision: 'acceptAlways' }, 'allowed_in_t3', 'This was already allowed in T3.'],
    ['allowed for the session in T3', { decision: 'acceptForSession' }, 'allowed_for_session_in_t3', 'This was already allowed in T3.'],
    ['declined in T3', { decision: 'decline', feedback: 'Not today.' }, 'declined_in_t3', 'This was already declined in T3.'],
    ['cancelled in T3', { decision: 'cancel' }, 'cancelled_in_t3', 'This was cancelled in T3.'],
    ['cancelled with its run', { status: 'cancelled' as const }, 't3_request_cancelled', 'The agent was stopped before it got an answer.'],
    ['expired', { status: 'expired' as const }, 't3_request_expired', 'The agent\'s session ended before it got an answer.'],
    ['over without a word of how', {}, 't3_request_completed', 'T3 no longer waits for this.'],
  ])('sends nothing once it was %s, and says so', async (_how, how, note, error) => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    t3.closes('header', 'request-header', { status: 'resolved', ...how });
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 409, error });
    expect(await closed(d)).toBe(note);
    expect(t3.state.responds).toEqual([]);
  });

  it('says how it ended while the machine was away', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.away = true;
    t3.drop();
    await later();
    const away = { status: 503, body: { error: expect.stringContaining('Studio') } };
    expect(await d.call('GET', url(found))).toMatchObject(away);
    expect(await d.call('POST', url(found), { requestId: 'request-header', mark: '0'.repeat(64), decision: 'accept' })).toMatchObject(away);
    expect((await card(d)).status).toBe('open');
    t3.closes('header', 'request-header', { status: 'resolved', decision: 'decline' });
    t3.state.away = false;
    await d.environments.checkLocal();
    await vi.waitFor(async () => expect(await closed(d)).toBe('declined_in_t3'), { timeout: 8000 });
    expect(t3.state.responds).toEqual([]);
  }, 20_000);

  it('shows it and takes no answer when the pairing may only read', async () => {
    const t3 = await anotherMachine();
    t3.session.scopes = ['orchestration:read'];
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const now = await read(d, found);
    expect(now).toMatchObject({ approval: { words: COMMAND }, kept: 'read_only' });
    expect(await press(d, found, { decision: 'accept' }, now.approval!.mark)).toMatchObject({ status: 403 });
    expect(t3.state.responds).toEqual([]);
    expect((await card(d)).status).toBe('open');
  });

  it('offers nothing when T3 says that the agent takes no answer any more', async () => {
    const t3 = await anotherMachine();
    wants(t3, {}, { responseCapability: { type: 'not_resumable', reason: 'Provider session ended.' } as never });
    const d = await dusk(t3);
    const found = await shown(d);
    const now = await read(d, found);
    expect(now).toMatchObject({ approval: { words: COMMAND, choices: [], takesReason: false }, kept: 'gone' });
    expect(await press(d, found, { decision: 'accept' }, now.approval!.mark))
      .toMatchObject({ status: 409, error: 'The agent\'s session has ended, so it takes no answer any more.' });
    expect(t3.state.responds).toEqual([]);
  });

  it.each([
    ['T3 has no words for it', { prompt: undefined }],
    ['T3 may have cut its words', { prompt: `Fetch: ${'x'.repeat(400)}` }],
    ['they are more than anybody reads', { prompt: 'x'.repeat(60_001) }],
    ['T3 says something of it that is not known here', { fullAccessOverride: 'another_reason' }],
  ])('says that it cannot show it and takes no answer when %s', async (_why, change) => {
    const t3 = await anotherMachine();
    wants(t3, change);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found.summary).toBe('Wants to run a command');
    expect(await read(d, found)).toEqual({ approval: null, kept: null, tried: null });
    expect(await press(d, found, { decision: 'accept' }, '0'.repeat(64))).toMatchObject({ status: 409 });
    expect(t3.state.responds).toEqual([]);
  });

  it('is not known by what a page asks for it on a card of another kind', async () => {
    const t3 = await anotherMachine();
    wants(t3, { requestKind: 'dynamic_tool_call' });
    const d = await dusk(t3);
    const found = await is(d, 'open');
    expect(found.summary).toBe('Review dynamic tool call in T3');
    expect((await d.call('GET', url(found))).status).toBe(404);
    expect((await d.call('POST', url(found), { requestId: 'request-header', mark: '0'.repeat(64), decision: 'accept' })).status).toBe(404);
    expect(t3.state.responds).toEqual([]);
  });

  it('goes out by a press on its card alone', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    const d = await dusk(t3);
    const found = await shown(d);
    const id = encodeURIComponent(found.id);
    const post = async (path: string, body: object) => {
      const { status, body: { error } } = await d.call('POST', path, body);
      return { status, error };
    };
    const refused = { status: 409, error: T3_ASKS };
    expect(await post(`/cards/${id}/take-default`, {})).toEqual(refused);
    expect(await post(`/cards/${id}/reply`, { message: 'Yes, go ahead.', clientRequestId: 'reply-1' })).toEqual(refused);
    for (const choice of ['approve', 'default']) expect(await post(`/cards/${id}/decide`, { decisions: [{ index: 0, choice }], clientRequestId: choice })).toEqual(refused);
    // Taking many cards off the list says nothing to their agents.
    expect(await post('/cards/batch-status', { ids: [found.id], status: 'done' })).toMatchObject({ status: 200 });
    await d.sync.syncNow(true);
    expect(await card(d)).toMatchObject({ status: 'done', resolutionNote: 'batch_done_in_inbox' });
    expect(t3.state.responds).toEqual([]);
    expect(t3.state.answers).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(t3.rows.get('header')!.pendingRuntimeRequest).toMatchObject({ status: 'pending' });
  });

  it('is nothing that a plan reads or answers, while it reads the question beside it', async () => {
    const t3 = await anotherMachine();
    // A yes that the person wrote to the agent is no answer to the request either.
    t3.asksLeave(listed('header', 'Website header'), { ...WISH, prompt: COMMAND }, {}, [...START, said('header-yes', 'user', 'Yes, run it.', 4)]);
    t3.hold(listed('shop', 'New shop'), [said('shop-start', 'user', 'Do the page.', 0), said('shop-asks', 'assistant', NEEDS('Merge the branch?'), 3)]);
    const plan = askPlan();
    const readAnswer = vi.fn(async () => { throw new Error('No plan is asked here.'); });
    const d = await dusk(t3, database(), {}, undefined, { readAsk: plan.readAsk, readAnswer });
    const found = await shown(d);
    await vi.waitFor(() => expect(plan.asked).toHaveLength(1), { timeout: 8000 });
    await d.sync.syncNow(true);
    await later();
    expect(plan.asked).toHaveLength(1);
    expect(JSON.stringify(plan.asked[0].question)).toContain('Merge the branch?');
    expect(JSON.stringify(plan.asked)).not.toMatch(/Website header|website build|Yes, run it/);
    expect(readAnswer).not.toHaveBeenCalled();
    expect(await card(d)).toMatchObject({ id: found.id, status: 'open', items: [] });
    expect((await card(d)).askReading).toBeUndefined();
    expect(t3.state.responds).toEqual([]);
  }, 20_000);

  it('is neither shown to nor answered by the maintenance chat, also not by an agent, "close all" or Undo', async () => {
    const t3 = await anotherMachine();
    wants(t3, { reason: 'The page needs its files.' });
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    const prompts: string[] = [];
    type Asked = { open: string | null; cards: { id: string }[]; more: Record<string, unknown> };
    let reply!: (asked: Asked) => Partial<Reading>;
    const d = await dusk(t3, database(), {}, undefined, {
      readMaintenance: async (prompt) => {
        prompts.push(prompt);
        const asked = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Asked;
        return { data: { say: '', changes: [], look: [], options: [], agent: '', opens: [], ...reply(asked) } };
      },
    });
    const found = await shown(d);
    // Enough other open cards that "close all" asks for confirmation first.
    for (let i = 1; i <= 25; i += 1) {
      d.store.upsertCard({
        ...found, id: undefined, fingerprint: `other-card-${i}`, kind: 'decision', priority: 'normal',
        title: `Other task ${i}`, summary: `Other task ${i}`, body: `Other task ${i}`, items: [],
        threadId: null, threadTitle: null, threadLink: null, sourceRef: null, askMessageId: null, metadata: {},
      });
    }
    const readChat = async () => (await d.call('GET', '/maintenance')).body as MaintenanceChat;
    const tell = async (text: string, about: MaintenanceThing | null = null, picks?: { answer: string; option: string }) => {
      const id = randomUUID();
      expect(await d.call('POST', '/maintenance/say', { chat: (await readChat()).id, id, text, about, picks, saw: picks?.answer, timeZone: 'UTC' })).toMatchObject({ status: 200 });
      return vi.waitFor(async () => {
        const answer = (await readChat()).messages.find((one): one is MaintenanceAnswer => one.from === 'agent' && one.to === id)!;
        expect(answer.state).toBe('ready');
        return answer;
      }, { timeout: 8000 });
    };
    const yes = ({ id, question }: MaintenanceAnswer) => tell(question!.options[0].label, null, { answer: id, option: question!.options[0].id });

    // The maintenance agent looks at the card, tries to allow it, and offers a tool agent in T3.
    reply = ({ open, more }) => (!Object.keys(more).length
      ? { look: [open!] }
      : {
        changes: [{ do: 'allow', ids: [open!], to: '', text: '', at: '', because: 'Allow this command' }],
        agent: 'Allow this command on Website header',
      });
    const askedAgent = await tell('Allow this command', { kind: 'card', id: found.id });
    expect(askedAgent.done).toMatchObject([{ state: 'refused', why: 'The app has no such thing to do.' }]);
    expect(askedAgent.question?.options[0].label).toBe('Yes, start it');
    await yes(askedAgent);
    expect(prompts.length).toBeGreaterThanOrEqual(2);
    for (const words of [COMMAND, 'needs its files']) expect(prompts.join('\n')).not.toContain(words);
    expect(t3.state.responds).toEqual([]);
    expect(t3.state.answers).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(t3.rows.get('header')!.pendingRuntimeRequest).toMatchObject({ status: 'pending' });
    expect((await card(d)).status).toBe('open');

    // "close all" over more than 25 cards closes them in Dusk alone, and says nothing to T3.
    reply = ({ cards }) => ({ changes: [{ do: 'close', ids: cards.map(({ id }) => id), to: '', text: '', at: '', because: 'close all' }] });
    const askedClose = await tell('close all');
    expect(askedClose.text).toContain('26 changes at once');
    expect((await card(d)).status).toBe('open');
    const closedAll = await yes(askedClose);
    expect(closedAll.done.filter(({ state }) => state === 'done')).toHaveLength(26);
    expect(await card(d)).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox' });
    expect(t3.state.responds).toEqual([]);
    expect(t3.state.answers).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(t3.rows.get('header')!.pendingRuntimeRequest).toMatchObject({ status: 'pending' });

    // Undo brings the card back in Dusk, still without answering T3; a press on the card still works.
    expect(await d.call('POST', '/maintenance/undo', { answer: closedAll.id, changes: closedAll.done.map(({ id }) => id) })).toMatchObject({ status: 200 });
    expect((await card(d)).status).toBe('open');
    expect(t3.state.responds).toEqual([]);
    expect(t3.state.answers).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(t3.rows.get('header')!.pendingRuntimeRequest).toMatchObject({ status: 'pending' });
    expect(await press(d, found, { decision: 'accept' })).toMatchObject({ status: 200 });
    expect(told(t3)).toEqual([['header', 'request-header', { decision: 'accept' }]]);
    expect(await closed(d)).toBe('allowed_in_dusk');
  }, 25_000);
});

describe('What was said to an approval while nobody knows whether it arrived', () => {
  /** What Dusk keeps of it. */
  const noted = (d: Dusk) => d.store.db.prepare('SELECT command_id AS id, drafts_json AS said FROM t3_answers').all() as { id: string; said: string }[];
  /** The connection breaks once T3 has it, or before. */
  async function lost(t3: Machine, arrives: boolean, answer: ApprovalAnswer = { decision: 'accept' }, dbPath = database()) {
    wants(t3);
    const d = await dusk(t3, dbPath);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    Object.assign(t3.state, arrives ? { says: null } : { loses: true });
    expect(await press(d, found, answer, mark)).toMatchObject({ status: 503, mayHaveArrived: true });
    Object.assign(t3.state, { loses: false, says: Promise.resolve() });
    return { d, found, mark };
  }

  it('is said on every page, and only the same goes out again, which T3 takes once', async () => {
    const t3 = await anotherMachine();
    const { d, found, mark } = await lost(t3, false, NO);
    expect(approvalOf(await card(d))).toMatchObject({ isUnsure: true });
    await online(d);
    expect(await read(d, found)).toMatchObject({ kept: null, tried: NO });
    for (const other of [{ decision: 'accept' }, { decision: 'decline' }] as const) {
      expect(await press(d, found, other, mark)).toMatchObject({ status: 409,
        error: 'Another answer to this may have arrived already. Only that one can be sent again.' });
    }
    expect(t3.state.responds).toEqual([]);
    const [{ id }] = noted(d);
    expect(await press(d, found, NO, mark)).toMatchObject({ status: 200 });
    expect(t3.state.responds).toMatchObject([{ commandId: id, ...NO }]);
    expect(await closed(d)).toBe('declined_in_dusk');
    expect(approvalOf(await card(d))!.isUnsure).toBeUndefined();
    // The words of the person go once T3 has them.
    expect(noted(d)).toMatchObject([{ said: 'null' }]);
  }, 20_000);

  it('does not go out again by itself, also not after a restart', async () => {
    const t3 = await anotherMachine();
    const dbPath = database();
    const { d, mark } = await lost(t3, false, { decision: 'accept' }, dbPath);
    await online(d);
    await d.sync.syncNow(true);
    await d.close();
    const again = await dusk(t3, dbPath);
    await online(again);
    await again.sync.syncNow(true);
    await later();
    expect(t3.state.responds).toEqual([]);
    const found = await is(again, 'open');
    expect(approvalOf(found)).toMatchObject({ isUnsure: true });
    // It takes the press of a person, and that still sends the one that set out.
    expect(await press(again, found, { decision: 'decline' }, mark)).toMatchObject({ status: 409 });
    expect(await press(again, found, { decision: 'accept' }, mark)).toMatchObject({ status: 200 });
    expect(t3.state.responds).toMatchObject([{ requestId: 'request-header', decision: 'accept' }]);
  }, 30_000);

  it('counts as given when T3 has it after all', async () => {
    const t3 = await anotherMachine();
    const { d } = await lost(t3, true);
    expect(await closed(d)).toBe('allowed_in_dusk');
    expect(t3.state.responds).toHaveLength(1);
  }, 20_000);

  it('is told from what somebody said in T3 meanwhile', async () => {
    const t3 = await anotherMachine();
    const { d, found, mark } = await lost(t3, false, NO);
    await online(d);
    t3.closes('header', 'request-header', { status: 'resolved', decision: 'decline', feedback: 'Not today.' });
    expect(await closed(d)).toBe('declined_in_t3');
    expect(await press(d, found, NO, mark)).toMatchObject({ status: 409, error: 'This was already declined in T3.' });
    expect(t3.state.responds).toEqual([]);
    expect(noted(d)).toMatchObject([{ said: 'null' }]);
  }, 20_000);

  it('does not count for the same words that T3 asks again, although T3 takes its ID once more', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    // T3 takes it, and the connection breaks before a word of that gets through. Then T3 asks the same under the same ID.
    t3.state.refuses = () => { t3.sendSlowly(2, t3.updated(t3.rows.get('header')!)); return null; };
    t3.state.says = null;
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 503, mayHaveArrived: true });
    wants(t3);
    Object.assign(t3.state, { refuses: null, says: Promise.resolve() });
    await online(d);
    expect((await read(d, found)).tried).toEqual({ decision: 'accept' });
    expect(await press(d, found, { decision: 'accept' }, mark)).toEqual({ status: 409, mayHaveArrived: undefined,
      error: 'T3 took this answer before and now asks the same again. Send it once more to answer that.' });
    expect((await card(d)).status).toBe('open');
    expect(await read(d, found)).toMatchObject({ kept: null, tried: null });
    expect(t3.rows.get('header')!.pendingRuntimeRequest).toMatchObject({ status: 'pending' });
    // From here on the card takes any answer, under an ID of its own.
    expect(await press(d, found, { decision: 'decline' })).toMatchObject({ status: 200 });
    const [first, again, next] = t3.state.responds;
    expect([again.commandId, next.commandId === first.commandId, next.decision]).toEqual([first.commandId, false, 'decline']);
    expect(await closed(d)).toBe('declined_in_dusk');
  }, 20_000);

  it('leaves the card free for an answer to other words', async () => {
    const t3 = await anotherMachine();
    const { d, found, mark } = await lost(t3, false);
    await online(d);
    t3.changesLeave('header', { prompt: 'pnpm --filter website deploy' });
    const now = await read(d, found);
    expect(now).toMatchObject({ approval: { words: 'pnpm --filter website deploy' }, tried: null });
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 409, error: 'The agent changed what it asks. Read it again, then answer.' });
    expect(await press(d, found, { decision: 'decline' }, now.approval!.mark)).toMatchObject({ status: 200 });
    expect(told(t3)).toEqual([['header', 'request-header', { decision: 'decline' }]]);
    expect(await closed(d)).toBe('declined_in_dusk');
  }, 20_000);

  it('leaves the card free for a later asking in the same words or another folder, and uses a new ID', async () => {
    const t3 = await anotherMachine();
    const { d, found, mark } = await lost(t3, false);
    const [{ id: firstId }] = noted(d);
    // While the machine is away, the first asking ends in T3 and the agent asks again in the same words and another folder.
    t3.state.away = true;
    t3.drop();
    await later();
    t3.closes('header', 'request-header', { status: 'resolved', decision: 'decline' });
    const nextAt = new Date(Date.now() + 1000).toISOString();
    t3.state.sessions = [{ id: 'session-1', driver: 'claude', status: 'running', cwd: '/work/shop' }];
    t3.asksLeaveNext('header', {}, nextAt);
    t3.state.away = false;
    await d.environments.checkLocal();
    await online(d);
    await vi.waitFor(async () => expect(linkedSource(await card(d))?.askAt).toBe(nextAt), { timeout: 8000 });
    const now = await read(d, found);
    expect(now).toMatchObject({ approval: { words: COMMAND, folder: '/work/shop' }, kept: null, tried: null });
    expect(now.approval!.mark).not.toBe(mark);
    expect(approvalOf(await card(d))!.isUnsure).toBeUndefined();
    expect(await press(d, found, { decision: 'decline' }, now.approval!.mark)).toMatchObject({ status: 200 });
    expect(t3.state.responds).toHaveLength(1);
    expect(t3.state.responds[0].commandId).not.toBe(firstId);
    expect(await closed(d)).toBe('declined_in_dusk');
  }, 20_000);

  it('leaves the card free when the agent moves to another folder at the same moment, and uses a new ID', async () => {
    const t3 = await anotherMachine();
    const { d, found, mark } = await lost(t3, false);
    const [{ id: firstId }] = noted(d);
    await online(d);
    t3.state.sessions = [{ id: 'session-1', driver: 'claude', status: 'running', cwd: '/work/shop' }];
    const now = await read(d, found);
    expect(now).toMatchObject({ approval: { words: COMMAND, folder: '/work/shop' }, kept: null, tried: null });
    expect(now.approval!.mark).not.toBe(mark);
    expect(await press(d, found, { decision: 'accept' }, now.approval!.mark)).toMatchObject({ status: 200 });
    expect(t3.state.responds).toHaveLength(1);
    expect(t3.state.responds[0].commandId).not.toBe(firstId);
    expect(await closed(d)).toBe('allowed_in_dusk');
  }, 20_000);

  it('tells a later asking in the same words allowed in T3 from one allowed in Dusk', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(await press(d, found, { decision: 'accept' })).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('allowed_in_dusk');
    await later();
    t3.asksLeaveNext('header', {});
    await is(d, 'open');
    t3.closes('header', 'request-header', { status: 'resolved', decision: 'accept' });
    expect(await closed(d)).toBe('allowed_in_t3');
  }, 20_000);

  it('is over when T3 refuses it, so another answer can go out', async () => {
    const t3 = await anotherMachine();
    const { d, found, mark } = await lost(t3, false);
    await online(d);
    t3.state.refuses = 'Provider session session-1 was not found.';
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 409,
      error: 'T3 on Studio did not take this answer. Open the thread in T3 and answer there.' });
    t3.state.refuses = null;
    expect((await read(d, found)).tried).toBeNull();
    expect(await press(d, found, { decision: 'decline' }, mark)).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('declined_in_dusk');
  }, 20_000);
});

describe('What was said to an approval when T3 breaks off without a reason', () => {
  const broken = async (breaksOff: 'before' | 'after') => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    t3.state.breaksOff = breaksOff;
    return { t3, d, found, mark };
  };

  it('counts as given when T3 has it', async () => {
    const { d, found, mark } = await broken('after');
    expect(await press(d, found, NO, mark)).toEqual({ status: 200, error: undefined, mayHaveArrived: undefined });
    expect(await closed(d)).toBe('declined_in_dusk');
  });

  it('does not count when T3 still waits, so another answer can go out', async () => {
    const { t3, d, found, mark } = await broken('before');
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 409,
      error: 'T3 on Studio did not take this answer. Open the thread in T3 and answer there.' });
    t3.state.breaksOff = null;
    expect(await press(d, found, { decision: 'decline' }, mark)).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('declined_in_dusk');
  });

  it('is in doubt when T3 cannot be asked again, and only the same goes out then', async () => {
    const { t3, d, found, mark } = await broken('before');
    t3.state.afterRead = () => { t3.state.failReads = 1; };
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 503, mayHaveArrived: true });
    Object.assign(t3.state, { breaksOff: null, afterRead: () => {}, failReads: 0 });
    expect(approvalOf(await card(d))).toMatchObject({ isUnsure: true });
    expect(await press(d, found, { decision: 'decline' }, mark)).toMatchObject({ status: 409,
      error: 'Another answer to this may have arrived already. Only that one can be sent again.' });
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 200 });
    const [first, again] = t3.state.responds;
    expect([t3.state.responds.length, again.commandId, again.decision]).toEqual([2, first.commandId, 'accept']);
  });

  it('is in doubt instead of saying not taken when the agent already moved to a newer asking', async () => {
    const { t3, d, found, mark } = await broken('after');
    t3.state.refuses = () => {
      queueMicrotask(() => t3.asksLeaveNext('header', {}));
      return null;
    };
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 503, mayHaveArrived: true });
    Object.assign(t3.state, { breaksOff: null, refuses: null });
    // The try for the asking before was not forgotten, yet the newer asking is free to answer.
    expect(d.store.answers.get(found.threadId!, 'request-header')).not.toBeNull();
    const now = await read(d, found);
    expect(now).toMatchObject({ approval: { words: COMMAND }, kept: null, tried: null });
    expect(now.approval!.mark).not.toBe(mark);
    expect(await press(d, found, { decision: 'decline' }, now.approval!.mark)).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('declined_in_dusk');
  }, 20_000);

  it('still counts as given when the provider session ended right after T3 took it', async () => {
    const { t3, d, found, mark } = await broken('after');
    t3.state.refuses = () => {
      t3.state.sessions = [];
      queueMicrotask(() => {
        const req = t3.rows.get('header')!;
        t3.closes('header', 'request-header', {
          status: 'resolved', decision: 'accept',
          responseCapability: { type: 'not_resumable', reason: 'Provider session ended.' },
        } as never);
        expect(req).toBeTruthy();
      });
      return null;
    };
    expect(await press(d, found, { decision: 'accept' }, mark)).toEqual({ status: 200, error: undefined, mayHaveArrived: undefined });
    expect(await closed(d)).toBe('allowed_in_dusk');
  }, 20_000);
});

// One of the agents asks for leave step by step, and T3 keeps all steps under one ID.
describe('The next step of an approval', () => {
  const DEPLOY = 'pnpm --filter website deploy';

  it.each([['with other words', { prompt: DEPLOY }, DEPLOY], ['in the same words', {}, COMMAND]])(
    'opens the card again and alerts again after an answer, %s', async (_how, change, words) => {
      const t3 = await anotherMachine();
      wants(t3);
      const d = await dusk(t3);
      const found = await shown(d);
      expect(await press(d, found, { decision: 'accept' })).toMatchObject({ status: 200 });
      expect(await closed(d)).toBe('allowed_in_dusk');
      await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
      await later();
      t3.asksLeaveNext('header', change);
      const again = await is(d, 'open');
      expect(again).toMatchObject({ id: found.id, resolutionNote: null });
      await vi.waitFor(() => expect(d.alerts).toEqual([found.id, found.id]));
      const now = await read(d, again);
      expect(now).toMatchObject({ approval: { words, choices: [{ decision: 'accept' }, { decision: 'acceptForSession' }, { decision: 'decline' }] }, kept: null, tried: null });
      expect(await press(d, again, { decision: 'decline' }, now.approval!.mark)).toMatchObject({ status: 200 });
      expect(told(t3)).toEqual([['header', 'request-header', { decision: 'accept' }], ['header', 'request-header', { decision: 'decline' }]]);
      expect(new Set(t3.state.responds.map(({ commandId }) => commandId)).size).toBe(2);
      expect(await closed(d)).toBe('declined_in_dusk');
      await later();
      expect(d.alerts).toHaveLength(2);
    }, 20_000);

  it.each([['although T3 dates it like the one before', true], ['and T3 dates it later', false]])(
    'opens a card again that a person closed without an answer when the agent wants something else, %s, and T3 saying the same again does not',
    async (_how, isSameTime) => {
      const t3 = await anotherMachine();
      wants(t3);
      const d = await dusk(t3);
      const found = await shown(d);
      await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
      await closeByHand(d, found);
      t3.asksLeaveNext('header', {}, found.askCreatedAt);
      await later();
      await d.sync.syncNow(true);
      expect((await card(d)).status).toBe('done');
      expect(d.alerts).toHaveLength(1);
      t3.asksLeaveNext('header', { prompt: DEPLOY }, isSameTime ? found.askCreatedAt : undefined);
      expect((await read(d, await is(d, 'open'))).approval).toMatchObject({ words: DEPLOY });
      await vi.waitFor(() => expect(d.alerts).toEqual([found.id, found.id]));
    }, 20_000);

  it('gets no answer that was meant for the one before, when the agent goes on to it at that very moment', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    let goOn!: () => void;
    t3.state.holdReads = new Promise((resolve) => { goOn = resolve; });
    const before = t3.state.reads.length;
    const pressed = press(d, found, { decision: 'accept' }, mark);
    await vi.waitFor(() => expect(t3.state.reads.length).toBeGreaterThan(before));
    // T3 has said that the first one waits, and not yet what that is.
    t3.asksLeaveNext('header', { prompt: DEPLOY });
    t3.state.holdReads = null;
    goOn();
    expect(await pressed).toMatchObject({ status: 409, error: 'The agent changed what it asks. Read it again, then answer.' });
    expect(t3.state.responds).toEqual([]);
  });

  it('shows nothing and takes no answer while T3 has only the words of the one before', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    const request = t3.rows.get('header')!.pendingRuntimeRequest as Pending;
    t3.closes('header', 'request-header', { status: 'resolved', decision: 'accept' });
    const next = { ...request, createdAt: new Date().toISOString() };
    t3.hold({ ...t3.rows.get('header')!, pendingRuntimeRequest: next }, undefined, [next]);
    t3.send(t3.updated(t3.rows.get('header')!));
    await vi.waitFor(async () => expect((await card(d)).askCreatedAt).toBe(next.createdAt), { timeout: 8000 });
    const refused = { status: 409, error: 'T3 is still writing down what the agent asks now. Try again in a moment.' };
    expect(await d.call('GET', url(found))).toMatchObject({ status: 409, body: { error: refused.error } });
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject(refused);
    expect(t3.state.responds).toEqual([]);
  });

  it('gets no answer that was meant for the same words of an earlier asking', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const { mark } = (await read(d, found)).approval!;
    // Somebody allows it in T3, and the agent asks for the very same once more.
    t3.closes('header', 'request-header', { status: 'resolved', decision: 'accept' });
    t3.asksLeaveNext('header', {});
    await later();
    const again = { status: 409, error: 'This was answered or withdrawn meanwhile, and the agent asks for the same again. Read it again, then answer.' };
    for (const answer of [{ decision: 'accept' }, { decision: 'decline' }] as const) expect(await press(d, found, answer, mark)).toMatchObject(again);
    expect(t3.state.responds).toEqual([]);
    const open = await is(d, 'open');
    const now = (await read(d, open)).approval!;
    expect(now).toMatchObject({ words: COMMAND });
    expect(await press(d, open, { decision: 'accept' }, now.mark)).toMatchObject({ status: 200 });
    expect(told(t3)).toEqual([['header', 'request-header', { decision: 'accept' }]]);
  });

  it.each<[string, { prompt?: string }]>([['with other words', { prompt: DEPLOY }], ['in the same words', {}]])(
    'keeps its card when T3 has it before the yes to the answer is here, %s', async (_how, change) => {
      const t3 = await anotherMachine();
      wants(t3);
      const d = await dusk(t3);
      const found = await shown(d);
      const { mark } = (await read(d, found)).approval!;
      let sayYes!: () => void;
      t3.state.says = new Promise((resolve) => { sayYes = resolve; });
      const pressed = press(d, found, { decision: 'accept' }, mark);
      await vi.waitFor(() => expect(t3.state.responds).toHaveLength(1));
      t3.asksLeaveNext('header', change);
      await later();
      sayYes();
      expect(await pressed).toMatchObject({ status: 200 });
      await later();
      await d.sync.syncNow(true);
      const open = await card(d);
      expect(open).toMatchObject({ id: found.id, status: 'open' });
      expect(await read(d, open)).toMatchObject({ approval: { words: change.prompt ?? COMMAND }, kept: null, tried: null });
      expect(t3.state.responds).toHaveLength(1);
    }, 20_000);

  it('changes what an open card shows without another alert', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    t3.asksLeaveNext('header', { prompt: DEPLOY });
    // A page reads the words again when this changes.
    await vi.waitFor(async () => expect(approvalOf(await card(d))!.version).not.toBe(approvalOf(found)!.version), { timeout: 5000 });
    expect((await read(d, found)).approval).toMatchObject({ words: DEPLOY });
    await later();
    expect(await card(d)).toMatchObject({ id: found.id, status: 'open' });
    expect(d.alerts).toEqual([found.id]);
  });

  it('is not taken for one when a late word of T3 comes from before the answer', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const [row, sequence] = [t3.rows.get('header')!, t3.state.sequence];
    expect(await press(d, found, { decision: 'accept' })).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('allowed_in_dusk');
    await later();
    t3.send(t3.updated(row, sequence));
    await later();
    await d.sync.syncNow(true);
    expect(await card(d)).toMatchObject({ status: 'done', resolutionNote: 'allowed_in_dusk' });
  });
});

describe('What T3 writes down of an answer', () => {
  /** When T3 wrote each thing that was said to an approval of the thread as a message of the person. Null for one that may still come. */
  const written = (d: Dusk) => new EnvironmentAskStore(d.store.db).copiedAt('studio', 'header', new Map());

  it('is a reason, and no plain yes or no', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    for (const decision of ['accept', 'decline'] as const) {
      expect(await press(d, found, { decision })).toMatchObject({ status: 200 });
      await later();
      expect(written(d)).toEqual([]);
      t3.asksLeaveNext('header', {});
      await is(d, 'open');
    }
    expect(await press(d, found, NO)).toMatchObject({ status: 200 });
    await vi.waitFor(() => expect(written(d)).toEqual([expect.any(Number)]));
  }, 20_000);

  it('may still come for the next step, although the reason that was given to the one before is there', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(await press(d, found, NO)).toMatchObject({ status: 200 });
    await vi.waitFor(() => expect(written(d)).toEqual([expect.any(Number)]));
    t3.asksLeaveNext('header', {});
    await is(d, 'open');
    // The list of T3 says that this one is over too, and nobody hears how it ended.
    t3.state.failReads = Infinity;
    t3.hold({ ...t3.rows.get('header')!, pendingRuntimeRequest: null });
    t3.send(t3.updated(t3.rows.get('header')!));
    await vi.waitFor(() => expect(written(d)).toEqual([expect.any(Number), null]));
  }, 20_000);
});

describe('An approval on this computer', () => {
  type History = ReturnType<typeof ownHistory>;
  const LEFT = { status: 409, error: 'T3 takes no answer to this from here. Answer it in T3, or connect this device in Machines.', mayHaveArrived: undefined };
  /** Nothing here sends anything. */
  function silent() {
    const tool = vi.spyOn(T3McpClient.prototype, 'callTool').mockResolvedValue({ ok: false, unavailable: true, error: 'T3 MCP connection failed' } as never);
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    return () => [...tool.mock.calls.filter(([, args]) => (args as { action?: string }).action === 'respond'), ...send.mock.calls];
  }
  async function asked(change: object = {}, dbPath = signUp(database())) {
    const history = ownHistory();
    history.hold(listed('header', 'Website header'), START);
    history.asksLeave('header', 'request-1', { ...WISH, prompt: COMMAND, ...change });
    const out = silent();
    const d = await dusk(null, dbPath, history.config);
    await d.sync.syncNow();
    return { history, d, out, found: await card(d) };
  }

  it('names its kind, shows what the agent wants to a person who looks, and leaves the answer to T3', async () => {
    const { d, out, found } = await asked({ reason: 'The page needs its files.' });
    expect(found).toMatchObject({ kind: 'auth_grant', priority: 'high', status: 'open', title: 'Website header: Wants to run a command',
      summary: 'Wants to run a command', body: 'Wants to run a command', recommendedDefault: null, items: [] });
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    const now = await read(d, found);
    expect(now).toEqual({ kept: 'not_connected', tried: null, approval: { requestId: 'request-1', mark: expect.any(String), kind: 'command', title: null, called: null, tool: null, words: COMMAND,
      fields: [], change: null, reason: 'The page needs its files.', app: null, hooks: null, despite: null, folder: '/work/website', choices: [], takesReason: false } });
    expect(await press(d, found, { decision: 'accept' }, now.approval!.mark)).toEqual(LEFT);
    const id = encodeURIComponent(found.id);
    // A page from before an update has a box for it.
    expect(await d.call('POST', `/cards/${id}/reply`, { message: 'Yes', clientRequestId: 'older-1' })).toMatchObject({ status: 409,
      body: { error: 'This has a form of its own now. Nothing was sent. Load this page again to answer it.' } });
    expect((await d.call('POST', `/cards/${id}/take-default`, {})).status).toBe(400);
    expect(out()).toEqual([]);
    expect(await card(d)).toMatchObject({ status: 'open' });
    for (const words of [COMMAND, 'needs its files']) expect(stored(d) + await toldPages(d)).not.toContain(words);
  });

  it.each<[string, Parameters<History['decided']>[1], string, string]>([
    ['allowed in T3', { decision: 'accept' }, 'allowed_in_t3', 'This was already allowed in T3.'],
    ['allowed for the session in T3', { decision: 'acceptForSession' }, 'allowed_for_session_in_t3', 'This was already allowed in T3.'],
    ['declined in T3', { decision: 'decline', feedback: 'Not today.' }, 'declined_in_t3', 'This was already declined in T3.'],
    ['cancelled in T3', { decision: 'cancel' }, 'cancelled_in_t3', 'This was cancelled in T3.'],
    ['cancelled with its run', { status: 'cancelled' }, 't3_request_cancelled', 'The agent was stopped before it got an answer.'],
    ['expired', { status: 'expired' }, 't3_request_expired', 'The agent\'s session ended before it got an answer.'],
  ])('closes once it was %s, and says so', async (_how, how, note, error) => {
    const { history, d, found } = await asked();
    const { mark } = (await read(d, found)).approval!;
    history.decided('request-1', how);
    expect(await read(d, found)).toMatchObject({ approval: { words: COMMAND }, kept: 'over' });
    await d.sync.syncNow();
    expect(await closed(d)).toBe(note);
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 409, error });
    // The closed card still says what was asked.
    expect(await read(d, found)).toMatchObject({ approval: { words: COMMAND }, kept: 'over' });
  });

  it.each<[string, { prompt?: string }]>([['with other words', { prompt: 'pnpm --filter website deploy' }], ['in the same words', {}]])(
    'opens again and alerts again when the agent goes on to its next step under the same ID after an answer, %s', async (_how, change) => {
      const { history, d, found } = await asked();
      await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
      history.decided('request-1', { decision: 'accept' });
      await d.sync.syncNow();
      expect(await closed(d)).toBe('allowed_in_t3');
      // T3 had that before Dusk read that the step before was over.
      history.asksLeave('header', 'request-1', { ...WISH, prompt: COMMAND, ...change }, 3);
      await d.sync.syncNow();
      expect(await card(d)).toMatchObject({ id: found.id, status: 'open', resolutionNote: null });
      expect(await read(d, found)).toMatchObject({ approval: { words: change.prompt ?? COMMAND }, kept: 'not_connected' });
      await vi.waitFor(() => expect(d.alerts).toEqual([found.id, found.id]));
      await d.sync.syncNow();
      await later();
      expect(d.alerts).toHaveLength(2);
    });

  it('stays closed when a person closed its card, until the agent wants something else', async () => {
    const { history, d, found } = await asked();
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    await closeByHand(d, found);
    await d.sync.syncNow();
    expect((await card(d)).status).toBe('done');
    history.asksLeave('header', 'request-1', { ...WISH, prompt: 'pnpm --filter website deploy' }, 3);
    await d.sync.syncNow();
    expect(await card(d)).toMatchObject({ id: found.id, status: 'open' });
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id, found.id]));
  });

  it('says so when T3\'s history cannot be read, and that it cannot show a kind that it does not know', async () => {
    const { history, d, found } = await asked();
    history.breaks();
    expect(await d.call('GET', url(found))).toMatchObject({ status: 503, body: { error: 'What the agent wants cannot be read right now.' } });
    history.works();
    history.asksLeave('header', 'request-1', { ...WISH, prompt: `Fetch: ${'x'.repeat(400)}` });
    expect(await read(d, found)).toEqual({ approval: null, kept: 'not_connected', tried: null });
    history.asksLeave('header', 'request-1', { ...WISH, requestKind: 'dynamic_tool_call' }, 2);
    await d.sync.syncNow();
    expect(await card(d)).toMatchObject({ status: 'open', summary: 'Waits for your approval in T3' });
    expect((await d.call('GET', url(found))).status).toBe(404);
  });

  /** Leaves the card as the version before wrote it, with the command in it. */
  async function asBefore(byHand: boolean) {
    const dbPath = signUp(database());
    const { history, d, found } = await asked({}, dbPath);
    if (byHand) await closeByHand(d, found);
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    d.store.db.prepare(`UPDATE cards SET title = ?, summary = ?, body = ?, priority = 'urgent', base_priority = 'urgent',
      metadata_json = json_set(json_remove(metadata_json, '$.t3Approval'), '$.t3RuntimeRequest.prompt', ?)`).run(`Website header: ${COMMAND}`, COMMAND, COMMAND, COMMAND);
    expect(stored(d)).toContain(COMMAND);
    await d.close();
    const next = await dusk(null, dbPath, history.config);
    await next.sync.syncNow();
    return { next, found };
  }

  it('loses the command that the version before kept with it, once its card is filed anew', async () => {
    const { next, found } = await asBefore(false);
    expect(await card(next)).toMatchObject({ id: found.id, status: 'open', summary: 'Wants to run a command', priority: 'high' });
    expect((await read(next, found)).approval).toMatchObject({ words: COMMAND });
    expect(JSON.stringify(next.store.db.prepare('SELECT * FROM cards').all())).not.toContain(COMMAND);
    await later();
    expect(next.alerts).toEqual([]);
  });

  it('stays closed after the update when a person closed its card before', async () => {
    const { next, found } = await asBefore(true);
    expect(await card(next)).toMatchObject({ id: found.id, status: 'done' });
    await later();
    expect(next.alerts).toEqual([]);
  });

  it('stays closed after the update when its card was tidied away long ago', async () => {
    const dbPath = signUp(database());
    const { history, d, found } = await asked({}, dbPath);
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    await closeByHand(d, found);
    // The version before had the command on the card, and kept only a hash of it once it tidied that away.
    d.store.db.prepare(`UPDATE cards SET title = ?, summary = ?, body = ?, updated_at = ?,
      metadata_json = json_set(json_remove(metadata_json, '$.t3Approval'), '$.t3RuntimeRequest.prompt', ?)`)
      .run(`Website header: ${COMMAND}`, COMMAND, COMMAND, new Date(Date.now() - 31 * 86_400_000).toISOString(), COMMAND);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    expect(await card(d)).toBeUndefined();
    await d.close();
    const next = await dusk(null, dbPath, history.config);
    await next.sync.syncNow();
    await later();
    expect((await card(next))?.status).not.toBe('open');
    expect(next.alerts).toEqual([]);
  }, 20_000);

  it('stays closed when the history can be read again, whose reader names the words in another way, until the agent wants something else', async () => {
    const history = ownHistory('studio');
    history.hold(listed('header', 'Website header'), START);
    // The history reader hides what looks like a key.
    history.asksLeave('header', 'request-1', { ...WISH, prompt: `${COMMAND} --key [masked:high-entropy]` });
    const t3 = await anotherMachine('studio', 'Studio');
    wants(t3, { prompt: `${COMMAND} --key made-up-key` }, { id: 'request-1', createdAt: at(1) });
    const d = await dusk(t3, database(), history.config);
    await online(d);
    await d.sync.syncNow(true);
    const found = await shown(d);
    expect(linkedSource(found)).toBeNull();
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    // Once the history could not be read for a while, the link takes the card over.
    const usual = { ...READER_BOUNDS };
    onTestFinished(() => { Object.assign(READER_BOUNDS, usual); });
    READER_BOUNDS.handOverMs = 0;
    history.breaks();
    const isLinked = (wanted: boolean) => vi.waitFor(async () => {
      await d.environments.checkLocal();
      await d.sync.syncNow(true);
      expect(linkedSource(await card(d)) !== null).toBe(wanted);
    }, { timeout: 8000, interval: 200 });
    await isLinked(true);
    await closeByHand(d, found);
    history.works();
    // The reader has the card again, with its own name for the words.
    await isLinked(false);
    expect(await card(d)).toMatchObject({ id: found.id, status: 'done' });
    const next = { prompt: 'pnpm --filter website deploy' };
    history.asksLeave('header', 'request-1', { ...WISH, ...next }, 3);
    t3.asksLeaveNext('header', next);
    await d.sync.syncNow(true);
    expect((await read(d, await is(d, 'open'))).approval).toMatchObject({ words: next.prompt });
    // A history that cannot be read has an alert of its own.
    await vi.waitFor(() => expect(d.alerts.filter((id) => !id.startsWith('auto-health:'))).toEqual([found.id, found.id]));
  }, 30_000);

  /** This computer is connected with itself, and its history reader works too. */
  async function connected(scopes = ['orchestration:read', 'orchestration:operate']) {
    const history = ownHistory('studio');
    history.hold(listed('header', 'Website header'), START);
    history.asksLeave('header', 'request-1', { ...WISH, prompt: COMMAND });
    const t3 = await anotherMachine('studio', 'Studio');
    t3.session.scopes = scopes;
    wants(t3, {}, { id: 'request-1' });
    const out = silent();
    const d = await dusk(t3, database(), history.config);
    await d.sync.syncNow();
    const found = await shown(d);
    expect(found.threadId).toBe('header');
    await online(d);
    return { t3, history, d, found, out };
  }

  it('is answered over the link when this computer is connected with itself', async () => {
    const { t3, history, d, found, out } = await connected();
    expect(await read(d, found)).toMatchObject({ approval: { words: COMMAND, takesReason: true }, kept: null });
    expect(await press(d, found, NO)).toMatchObject({ status: 200 });
    expect(told(t3)).toEqual([['header', 'request-1', NO]]);
    expect(out()).toEqual([]);
    expect(await closed(d)).toBe('declined_in_dusk');
    history.decided('request-1', NO);
    await d.sync.syncNow();
    expect(await closed(d)).toBe('declined_in_dusk');
    expect(d.alerts).toEqual([found.id]);
  });

  it('opens its card again for the next step, although T3 has that before its yes to the answer is here', async () => {
    const { t3, history, d, found } = await connected();
    t3.state.refuses = () => {
      // The agent goes on for a moment before it asks again.
      history.asksLeave('header', 'request-1', { ...WISH, prompt: COMMAND }, (Date.now() + 10 - Date.parse(at(0))) / 60_000);
      return null;
    };
    expect(await press(d, found, { decision: 'accept' })).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('allowed_in_dusk');
    await d.sync.syncNow();
    expect(await card(d)).toMatchObject({ id: found.id, status: 'open' });
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id, found.id]));
  });

  it.each([
    ['', undefined, 'away', { status: 503, error: 'Studio cannot be reached right now.' }],
    [', and may only read there', ['orchestration:read'], 'read_only',
      { status: 409, error: 'T3 takes no answer to this from here. Answer it in T3, or allow answers in Machines.' }],
  ] as const)('shows what the history says while its own T3 is away, and that nothing can be answered until then%s', async (_how, scopes, kept, refusal) => {
    const { t3, d, found } = await connected(scopes && [...scopes]);
    const { mark } = (await read(d, found)).approval!;
    t3.state.away = true;
    t3.drop();
    await vi.waitFor(async () => expect((await d.feed()).environments[0].status).not.toBe('online'), { timeout: 8000 });
    expect(await read(d, found)).toMatchObject({ approval: { words: COMMAND, choices: [] }, kept, tried: null });
    // Dusk waits a minute for it to come back. After that it still does not say that this computer is not connected.
    const real = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 90_000);
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject(refusal);
    vi.mocked(Date.now).mockRestore();
    expect(t3.state.responds).toEqual([]);
  }, 20_000);

  it('says what is left to do when it is connected only to read', async () => {
    const { t3, d, found } = await connected(['orchestration:read']);
    const now = await read(d, found);
    expect(now).toMatchObject({ approval: { words: COMMAND }, kept: 'read_only' });
    expect(await press(d, found, { decision: 'accept' }, now.approval!.mark)).toMatchObject({ status: expect.any(Number), error: expect.stringContaining('Machines') });
    expect(t3.state.responds).toEqual([]);
  });

  it('marks the card unsure after a lost answer even when the history reader masked a token in the command', async () => {
    const history = ownHistory('studio');
    history.hold(listed('header', 'Website header'), START);
    history.asksLeave('header', 'request-1', { ...WISH, prompt: `${COMMAND} --key [masked:high-entropy]` });
    const t3 = await anotherMachine('studio', 'Studio');
    wants(t3, { prompt: `${COMMAND} --key made-up-key` }, { id: 'request-1' });
    const d = await dusk(t3, database(), history.config);
    await d.sync.syncNow();
    const found = await shown(d);
    expect(linkedSource(found)).toBeNull();
    await online(d);
    const { mark } = (await read(d, found)).approval!;
    t3.state.loses = true;
    expect(await press(d, found, { decision: 'accept' }, mark)).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(approvalOf(await card(d))).toMatchObject({ isUnsure: true });
  }, 20_000);
});

describe('What Claude and sibling tool entries ask', () => {
  const CLAUDE_REF = (nativeId = 'toolu_01ExampleCommandCall0001') => ({ driver: 'claudeAgent', nativeId });
  const CLAUDE_ID = (nativeId = 'toolu_01ExampleCommandCall0001') => `turn-item:provider:claudeAgent:native-item:${encodeURIComponent(nativeId)}`;
  const LONG_CMD = `pnpm --filter website build --release-notes ${'alpha-beta-gamma-'.repeat(30)}--finish`;
  const CLAUDE_PROVIDER = {
    instanceId: 'claudeAgent', driver: 'claudeAgent', displayName: 'Claude', enabled: true, status: 'ready', models: [],
  };

  it('shows the full command from the sibling entry on an older T3 where prompt is the description, over link and local history', async () => {
    const description = 'Build the website bundle with release notes';
    const ref = CLAUDE_REF('toolu_01OldT3ShellCommand00001');
    const sibling = {
      id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', providerTurnId: 'turn-1',
      type: 'command_execution', status: 'running', nativeItemRef: ref, input: LONG_CMD, description,
    };
    const wish = { ...WISH, prompt: description, runId: 'run:header:1', providerTurnId: 'turn-1', nativeItemRef: ref };

    // Over the link
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    t3.asksLeave(listed('header', 'Website header'), wish, {}, START, sibling);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found).toMatchObject({ summary: 'Wants to run a command', title: 'Website header: Wants to run a command' });
    const now = await read(d, found);
    expect(now.approval).toMatchObject({ kind: 'command', words: LONG_CMD, called: description, tool: null, fields: [], change: null });
    expect(await press(d, found, { decision: 'accept' }, now.approval!.mark)).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('allowed_in_dusk');
    for (const secret of [LONG_CMD, description]) expect(stored(d) + await toldPages(d)).not.toContain(secret);

    // From this computer's own history
    const history = ownHistory();
    history.hold(listed('header', 'Website header'), START);
    history.asksLeave('header', 'request-1', wish, 1, sibling);
    const local = await dusk(null, signUp(database()), history.config);
    await local.sync.syncNow();
    const localCard = await card(local);
    expect(localCard).toMatchObject({ summary: 'Wants to run a command' });
    expect((await read(local, localCard)).approval).toMatchObject({ kind: 'command', words: LONG_CMD, called: description });
    for (const secret of [LONG_CMD, description]) expect(stored(local) + await toldPages(local)).not.toContain(secret);
  });

  it('shows a >400-letter Claude shell command verbatim with its description above it on current T3', async () => {
    const description = 'Build the website bundle';
    const ref = CLAUDE_REF('toolu_01CurrentShellCommand001');
    const sibling = {
      id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', providerTurnId: 'turn-1',
      type: 'command_execution', status: 'running', nativeItemRef: ref, input: LONG_CMD, description,
    };
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    t3.asksLeave(listed('header', 'Website header'), { ...WISH, prompt: LONG_CMD, runId: 'run:header:1', providerTurnId: 'turn-1', nativeItemRef: ref }, {}, START, sibling);
    const d = await dusk(t3);
    const found = await shown(d);
    const now = await read(d, found);
    expect(now.approval).toMatchObject({ kind: 'command', words: LONG_CMD, called: description });
    expect(await press(d, found, { decision: 'accept' }, now.approval!.mark)).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('allowed_in_dusk');
  });

  it('never calls a Claude MCP tool a command on card, list or alert, and reads it even when t3-history masks a high-entropy tool ID', async () => {
    const nativeId = 'toolu_01Xk9mNpQrStUvWxYz23456789AbCdEf';
    const ref = CLAUDE_REF(nativeId);
    const sibling = {
      id: CLAUDE_ID(nativeId), threadId: 'header', runId: 'run:header:1', providerTurnId: 'turn-1',
      type: 'dynamic_tool', status: 'running', nativeItemRef: ref,
      toolName: 'mcp__post__send_note',
      input: { recipient: 'alex@example.test', subject: 'Build note', metadata: { priority: 2, draft: false } },
    };
    const wish = {
      ...WISH, requestKind: 'command', prompt: 'Claude wants to use mcp__post__send_note',
      runId: 'run:header:1', providerTurnId: 'turn-1', nativeItemRef: ref,
    };

    // Over the link
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    t3.asksLeave(listed('header', 'Website header'), wish, {}, START, sibling);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found.summary).toBe('Wants to use a tool');
    expect(found.title).toBe('Website header: Wants to use a tool');
    expect(found.summary.toLowerCase()).not.toContain('command');
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    const alertPayload = String(vi.mocked(webpush.sendNotification).mock.calls[0]?.[1] ?? '');
    expect(alertPayload).toContain('Wants to use a tool');
    expect(alertPayload.toLowerCase()).not.toContain('command');
    const now = await read(d, found);
    expect(now.approval).toMatchObject({
      kind: 'tool',
      tool: 'mcp__post__send_note',
      called: 'Claude wants to use mcp__post__send_note',
      words: '',
      fields: [
        { name: 'recipient', value: 'alex@example.test', isCode: true },
        { name: 'subject', value: 'Build note', isCode: true },
        { name: 'metadata', value: '{\n  "priority": 2,\n  "draft": false\n}', isCode: true },
      ],
    });
    for (const secret of ['alex@example.test', 'Build note', 'mcp__post__send_note']) {
      expect(stored(d) + await toldPages(d)).not.toContain(secret);
    }

    // From local history when `t3-history` masks the high-entropy nativeId after SQLite runs
    const history = ownHistory();
    history.hold(listed('header', 'Website header'), START);
    history.asksLeave('header', 'request-1', wish, 1, sibling);
    history.masks(nativeId);
    const local = await dusk(null, signUp(database()), history.config);
    await local.sync.syncNow();
    const localCard = await card(local);
    expect(localCard.summary).toBe('Wants to use a tool');
    expect(approvalOf(localCard)?.siblingId).toBeNull();
    expect((await read(local, localCard)).approval).toMatchObject({
      kind: 'tool',
      tool: 'mcp__post__send_note',
      fields: expect.arrayContaining([{ name: 'recipient', value: 'alex@example.test', isCode: true }]),
    });
  });

  it('shows WebFetch as a tool and Read as a file read from their sibling entries', async () => {
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    const webRef = CLAUDE_REF('toolu_01WebFetchCall00000001');
    t3.asksLeave(
      listed('web', 'Check docs'),
      { ...WISH, requestKind: 'command', prompt: 'Claude wants to fetch https://docs.example.test/guide', runId: 'run:web:1', nativeItemRef: webRef },
      { id: 'request-web' },
      START,
      { id: CLAUDE_ID(webRef.nativeId), threadId: 'web', runId: 'run:web:1', type: 'web_search', title: 'Web fetch', patterns: ['https://docs.example.test/guide'], nativeItemRef: webRef },
    );
    const readRef = CLAUDE_REF('toolu_01ReadFileCall00000001');
    t3.asksLeave(
      listed('read', 'Check config'),
      { ...WISH, requestKind: 'file-read', prompt: 'Claude wants to read config.json', runId: 'run:read:1', nativeItemRef: readRef },
      { id: 'request-read' },
      START,
      { id: CLAUDE_ID(readRef.nativeId), threadId: 'read', runId: 'run:read:1', type: 'dynamic_tool', toolName: 'Read', input: { file_path: '/work/website/config.json', offset: 10 }, nativeItemRef: readRef },
    );
    const d = await dusk(t3);
    const board = await vi.waitFor(async () => {
      const b = await d.board();
      expect(approvalOf(b['Check docs'])?.version).toBeTruthy();
      expect(approvalOf(b['Check config'])?.version).toBeTruthy();
      return b;
    }, { timeout: 5000 });
    expect(board['Check docs'].summary).toBe('Wants to use a tool');
    expect((await read(d, board['Check docs'])).approval).toMatchObject({
      kind: 'tool', tool: 'Web fetch', words: 'https://docs.example.test/guide', called: 'Claude wants to fetch https://docs.example.test/guide',
    });
    expect(board['Check config'].summary).toBe('Wants to read a file');
    expect((await read(d, board['Check config'])).approval).toMatchObject({
      kind: 'file-read', tool: 'Read', fields: [{ name: 'file_path', value: '/work/website/config.json', isCode: true }, { name: 'offset', value: '10', isCode: true }],
    });
  });

  it('shows file changes with diff, before/after, or omitted content, and still attributes allowed_in_dusk after T3 adds a post-execution diff', async () => {
    const ref = CLAUDE_REF('toolu_01EditNotesFile0000001');
    const sibling = {
      id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', providerTurnId: 'turn-1',
      type: 'file_change', status: 'running', nativeItemRef: ref, fileName: 'notes.txt', operation: 'edit',
    };
    const wish = {
      ...WISH, requestKind: 'file-change', prompt: 'Claude wants to edit notes.txt',
      runId: 'run:header:1', providerTurnId: 'turn-1', nativeItemRef: ref,
    };
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    t3.asksLeave(listed('header', 'Website header'), wish, {}, START, sibling);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found.summary).toBe('Wants to change files');
    const initial = await read(d, found);
    expect(initial.approval).toMatchObject({
      kind: 'file-change',
      words: 'notes.txt',
      called: 'Claude wants to edit notes.txt',
      change: { diff: null, before: null, after: null, omitted: true },
    });

    // T3 takes the answer and breaks off before replying, then populates diffStr on the sibling entry when the edit executes.
    t3.state.breaksOff = 'after';
    const first = await press(d, found, { decision: 'accept' }, initial.approval!.mark);
    expect(first).toMatchObject({ status: 200 });
    t3.setSibling('header', { ...sibling, status: 'completed', diffStr: '--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-old\n+new' }, true);
    await later();
    expect(await closed(d)).toBe('allowed_in_dusk');

    // A diffStr and oldStr/newStr render verbatim, while a transport-truncated diff fails safe.
    const t3b = await anotherMachine('studio-2', 'Studio 2');
    t3b.state.providers = [CLAUDE_PROVIDER];
    t3b.asksLeave(listed('header', 'Website header'), wish, {}, START, {
      ...sibling, diffStr: '--- a/notes.txt\n+++ b/notes.txt\n-old\n+new',
    });
    const d2 = await dusk(t3b);
    const found2 = await shown(d2);
    expect((await read(d2, found2)).approval).toMatchObject({
      kind: 'file-change', words: 'notes.txt', change: { diff: '--- a/notes.txt\n+++ b/notes.txt\n-old\n+new', before: null, after: null, omitted: false },
    });
    t3b.setSibling('header', { ...sibling, oldStr: 'before text', newStr: 'after text' }, false);
    expect((await read(d2, found2)).approval).toMatchObject({
      kind: 'file-change', change: { diff: null, before: 'before text', after: 'after text', omitted: false },
    });
    t3b.setSibling('header', { ...sibling, diffStr: '--- a/notes.txt\n… output truncated for transport' }, false);
    expect((await read(d2, found2)).approval).toBeNull();
  });

  it('refuses answer buttons and never calls it a command when a Claude sibling entry is missing, streaming empty, or unrecognized', async () => {
    const ref = CLAUDE_REF('toolu_01AgentWithoutSibling1');
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    t3.asksLeave(
      listed('header', 'Website header'),
      { ...WISH, requestKind: 'command', prompt: 'Claude wants to use Agent', runId: 'run:header:1', nativeItemRef: ref },
      {},
      START,
      null,
    );
    const d = await dusk(t3);
    const found = await shown(d, 10_000);
    expect(found.summary).toBe('Asks for your permission');
    expect(found.summary.toLowerCase()).not.toContain('command');
    expect((await read(d, found)).approval).toBeNull();
    expect(await press(d, found, { decision: 'accept' }, '0'.repeat(64))).toMatchObject({ status: 409 });
    expect(t3.state.responds).toEqual([]);

    // Streaming empty command input still refuses to show answer buttons.
    t3.setSibling('header', { id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', type: 'command_execution', input: '', nativeItemRef: ref }, false);
    expect((await read(d, found)).approval).toBeNull();

    // Unrecognized sibling type fails safe.
    t3.setSibling('header', { id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', type: 'unknown_future_action', nativeItemRef: ref }, false);
    expect((await read(d, found)).approval).toBeNull();

    // Transport-truncated dynamic tool input fails safe.
    t3.setSibling('header', {
      id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', type: 'dynamic_tool',
      toolName: 'mcp__post__send_note', input: { body: 'hello\n… output truncated for transport' }, nativeItemRef: ref,
    }, false);
    expect((await read(d, found)).approval).toBeNull();

    // Claude mcp-elicitation without a sibling stays whole.
    const t3e = await anotherMachine('studio-e', 'Studio E');
    t3e.state.providers = [CLAUDE_PROVIDER];
    t3e.asksLeave(
      listed('header', 'Website header'),
      { ...WISH, requestKind: 'mcp-elicitation', prompt: 'Allow publishing release 1.2?', appName: 'Deployer', nativeItemRef: CLAUDE_REF('mcp-elicitation:1') },
      {},
      START,
      null,
    );
    const de = await dusk(t3e);
    const foundE = await shown(de);
    expect((await read(de, foundE)).approval).toMatchObject({ kind: 'mcp-elicitation', words: 'Allow publishing release 1.2?', app: 'Deployer' });
  }, 15_000);

  it('holds back a premature alert until a late Claude sibling arrives, updates when it grows, and refuses a stale press if the sibling changes before POST', async () => {
    const ref = CLAUDE_REF('toolu_01LateArrivingSibling1');
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    t3.asksLeave(
      listed('header', 'Website header'),
      { ...WISH, requestKind: 'command', prompt: 'Claude wants to use mcp__mail__send', runId: 'run:header:1', nativeItemRef: ref },
      {},
      START,
      null,
    );
    const d = await dusk(t3);
    await online(d);
    await later();
    // While waiting for the sibling action entry, no premature "Command" card or alert goes out.
    expect(await card(d)).toBeUndefined();
    expect(d.alerts).toEqual([]);

    // Sibling arrives a moment later: card is filed as a tool, and one alert fires with the tool line.
    const sibling = {
      id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', type: 'dynamic_tool',
      toolName: 'mcp__mail__send', input: { to: 'sam@example.test', body: 'First version' }, nativeItemRef: ref,
    };
    t3.setSibling('header', sibling, true);
    const updatedCard = await shown(d);
    expect(updatedCard.summary).toBe('Wants to use a tool');
    await vi.waitFor(() => expect(d.alerts).toEqual([updatedCard.id]));
    const alertPayload = String(vi.mocked(webpush.sendNotification).mock.calls[0]?.[1] ?? '');
    expect(alertPayload).toContain('Wants to use a tool');
    expect(alertPayload.toLowerCase()).not.toContain('command');
    const versionFirst = approvalOf(updatedCard)!.version;
    const firstRead = (await read(d, updatedCard)).approval!;
    expect(firstRead.fields).toEqual([
      { name: 'to', value: 'sam@example.test', isCode: true },
      { name: 'body', value: 'First version', isCode: true },
    ]);

    // Sibling grows live: card version updates so an open page re-reads by itself.
    t3.setSibling('header', { ...sibling, input: { to: 'sam@example.test', body: 'First version — grown' } }, true);
    const grownCard = await vi.waitFor(async () => {
      const c = await card(d);
      expect(approvalOf(c)?.version).not.toBe(versionFirst);
      return c;
    }, { timeout: 5000 });
    const grownRead = (await read(d, grownCard)).approval!;
    expect(grownRead.mark).not.toBe(firstRead.mark);

    // Sibling changes silently before the person's press arrives: POST refuses with 409, nothing sent, re-read gets new mark.
    t3.setSibling('header', { ...sibling, input: { to: 'other@example.test', body: 'Changed version' } }, false);
    expect(await press(d, grownCard, { decision: 'accept' }, grownRead.mark)).toMatchObject({
      status: 409,
      error: 'The agent changed what it asks. Read it again, then answer.',
    });
    expect(t3.state.responds).toEqual([]);
    const secondRead = (await read(d, grownCard)).approval!;
    expect(secondRead.mark).not.toBe(grownRead.mark);
    expect(secondRead.fields).toEqual([
      { name: 'to', value: 'other@example.test', isCode: true },
      { name: 'body', value: 'Changed version', isCode: true },
    ]);
    expect(await press(d, grownCard, { decision: 'accept' }, secondRead.mark)).toMatchObject({ status: 200 });
    expect(await closed(d)).toBe('allowed_in_dusk');
  }, 15_000);

  it('keeps Codex whole prompts with cwd, uses Codex file_change diff when sibling says more, and resolves ACP v2 scoped sibling IDs', async () => {
    const t3 = await anotherMachine();

    // Codex command with cwd line appended to prompt
    const codexCmdRef = { driver: 'codex', nativeId: 'cmd_1' };
    t3.asksLeave(
      listed('codex-cmd', 'Codex build', { providerInstanceId: 'codex' }),
      { ...WISH, requestKind: 'command', prompt: `${COMMAND}\ncwd /work/website`, runId: 'run:codex-cmd:1', nativeItemRef: codexCmdRef },
      { id: 'request-codex-cmd' },
      START,
      { id: 'turn-item:provider:codex:native-item:cmd_1', threadId: 'codex-cmd', runId: 'run:codex-cmd:1', type: 'command_execution', input: COMMAND, nativeItemRef: codexCmdRef },
    );

    // Codex file_change where sibling carries diffStr
    const codexFileRef = { driver: 'codex', nativeId: 'patch_1' };
    t3.asksLeave(
      listed('codex-file', 'Codex edit', { providerInstanceId: 'codex' }),
      { ...WISH, requestKind: 'file-change', prompt: 'update src/app.ts', runId: 'run:codex-file:1', nativeItemRef: codexFileRef },
      { id: 'request-codex-file' },
      START,
      {
        id: 'turn-item:provider:codex:native-item:patch_1', threadId: 'codex-file', runId: 'run:codex-file:1',
        type: 'file_change', fileName: 'src/app.ts', operation: 'update', diffStr: '--- a/src/app.ts\n+++ b/src/app.ts\n+console.log(1)', nativeItemRef: codexFileRef,
      },
    );

    // ACP v2 scoped sibling ID (`provider-instance:<instanceId>:<nativeId>`)
    const acpRef = { driver: 'acpRegistry', nativeId: 'call-42' };
    const scopedAcpId = `turn-item:provider:acpRegistry:native-item:${encodeURIComponent('provider-instance:agent:call-42')}`;
    t3.asksLeave(
      listed('acp-tool', 'ACP call', { providerInstanceId: 'agent' }),
      { ...WISH, requestKind: 'command', prompt: 'Run helper tool', runId: 'run:acp-tool:1', nativeItemRef: acpRef },
      { id: 'request-acp-tool' },
      START,
      { id: scopedAcpId, threadId: 'acp-tool', runId: 'run:acp-tool:1', type: 'dynamic_tool', toolName: 'send_report', input: { channel: 'ops' }, nativeItemRef: acpRef },
    );

    const d = await dusk(t3);
    const board = await vi.waitFor(async () => {
      const b = await d.board();
      expect(approvalOf(b['Codex build'])?.version).toBeTruthy();
      expect(approvalOf(b['Codex edit'])?.version).toBeTruthy();
      expect(approvalOf(b['ACP call'])?.version).toBeTruthy();
      return b;
    }, { timeout: 5000 });

    expect((await read(d, board['Codex build'])).approval).toMatchObject({
      kind: 'command', words: `${COMMAND}\ncwd /work/website`, called: null,
    });
    expect((await read(d, board['Codex edit'])).approval).toMatchObject({
      kind: 'file-change', words: 'src/app.ts', change: { diff: '--- a/src/app.ts\n+++ b/src/app.ts\n+console.log(1)', omitted: false },
    });
    expect(board['ACP call'].summary).toBe('Wants to use a tool');
    expect((await read(d, board['ACP call'])).approval).toMatchObject({
      kind: 'tool', tool: 'send_report', called: 'Run helper tool', fields: [{ name: 'channel', value: 'ops', isCode: true }],
    });
  });

  it('fails closed when driver is missing or non-Codex without a sibling, resolves fallbackDriver from host catalog and local history, and rejects trailing ellipsis', async () => {
    const CODEX_PROVIDER = {
      instanceId: 'codex-slot', driver: 'codex', displayName: 'Codex', enabled: true, status: 'ready', models: [],
    };
    const withoutRef = { ...WISH, nativeItemRef: undefined };

    // Over the link: Claude thread with no nativeItemRef and a description-only prompt fails closed (uses host catalog fallbackDriver).
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER, CODEX_PROVIDER];
    t3.asksLeave(listed('header', 'Website header'), { ...withoutRef, prompt: 'Build the website bundle' }, {}, START, null);
    // Codex thread with no nativeItemRef resolves fallbackDriver='codex' from host catalog -> whole when complete, null when truncated with trailing "…".
    t3.asksLeave(
      listed('codex-ok', 'Codex plain', { providerInstanceId: 'codex-slot' }),
      { ...withoutRef, prompt: COMMAND },
      { id: 'request-codex-ok' },
      START,
      null,
    );
    t3.asksLeave(
      listed('codex-cut', 'Codex cut', { providerInstanceId: 'codex-slot' }),
      { ...withoutRef, prompt: 'pnpm --filter website build --release-notes alpha…' },
      { id: 'request-codex-cut' },
      START,
      null,
    );
    // Unknown provider instance (not in catalog) with no nativeItemRef fails closed too.
    expect(resolvedApprovalKind('command', null, null)).toBe('other');
    expect(approvalNow({ id: 'req-x', createdAt: at(1), responseCapability: { type: 'live' } }, { type: 'approval_request', requestId: 'req-x', ...withoutRef, prompt: 'Build the website bundle' }, '/work/website', null)).toBeNull();

    const d = await dusk(t3);
    const board = await vi.waitFor(async () => {
      const b = await d.board();
      expect(approvalOf(b['Website header'])?.version).toBeTruthy();
      expect(approvalOf(b['Codex plain'])?.version).toBeTruthy();
      expect(approvalOf(b['Codex cut'])?.version).toBeTruthy();
      return b;
    }, { timeout: 10_000 });

    expect(board['Website header'].summary).toBe('Asks for your permission');
    expect((await read(d, board['Website header'])).approval).toBeNull();
    expect(await press(d, board['Website header'], { decision: 'accept' }, '0'.repeat(64))).toMatchObject({ status: 409 });

    expect(board['Codex plain'].summary).toBe('Wants to run a command');
    expect((await read(d, board['Codex plain'])).approval).toMatchObject({ kind: 'command', words: COMMAND });

    expect(board['Codex cut'].summary).toBe('Wants to run a command');
    expect((await read(d, board['Codex cut'])).approval).toBeNull();
    expect(t3.state.responds).toEqual([]);

    // Local history: reads t.default_provider as fallbackDriver (claude fails closed; codex works unless truncated with "…").
    const history = ownHistory();
    history.hold(listed('header', 'Website header'), START);
    history.asksLeave('header', 'request-claude', { ...withoutRef, prompt: 'Build the website bundle' });
    history.hold(listed('codex-local', 'Codex local'), [said('codex-local-start', 'user', 'Please begin.', 0)]);
    history.change("UPDATE orchestration_v2_projection_threads SET default_provider = 'codex' WHERE thread_id = 'codex-local'");
    history.asksLeave('codex-local', 'request-codex-local', { ...withoutRef, prompt: COMMAND });
    history.hold(listed('codex-local-cut', 'Codex local cut'), [said('codex-local-cut-start', 'user', 'Please begin.', 0)]);
    history.change("UPDATE orchestration_v2_projection_threads SET default_provider = 'codex' WHERE thread_id = 'codex-local-cut'");
    history.asksLeave('codex-local-cut', 'request-codex-local-cut', { ...withoutRef, prompt: 'pnpm --filter website build…' });

    const local = await dusk(null, signUp(database()), history.config);
    await local.sync.syncNow();
    const localBoard = await local.board();
    expect(localBoard['Website header'].summary).toBe('Asks for your permission');
    expect((await read(local, localBoard['Website header'])).approval).toBeNull();
    expect(localBoard['Codex local'].summary).toBe('Wants to run a command');
    expect((await read(local, localBoard['Codex local'])).approval).toMatchObject({ kind: 'command', words: COMMAND });
    expect((await read(local, localBoard['Codex local cut'])).approval).toBeNull();
  }, 20_000);

  it('holds back premature alerts when snapshot arrives before catalog or an ACP dynamic_tool sibling arrives late, and re-evaluates on catalog', async () => {
    const CODEX_PROVIDER = {
      instanceId: 'codex-slot', driver: 'codex', displayName: 'Codex', enabled: true, status: 'ready', models: [],
    };
    const ACP_PROVIDER = {
      instanceId: 'agent', driver: 'acpRegistry', displayName: 'ACP', enabled: true, status: 'ready', models: [],
    };

    // Case 1: Startup race where snapshot arrives while catalog is still in flight.
    let releaseCatalog!: () => void;
    const t3 = await anotherMachine();
    t3.state.providers = [CODEX_PROVIDER, CLAUDE_PROVIDER];
    t3.state.holdCatalog = new Promise<void>((resolve) => { releaseCatalog = resolve; });
    t3.asksLeave(
      listed('codex-wait', 'Codex waits for catalog', { providerInstanceId: 'codex-slot' }),
      { ...WISH, nativeItemRef: undefined, prompt: COMMAND },
      { id: 'request-codex-wait' },
      START,
      null,
    );
    t3.asksLeave(
      listed('claude-wait', 'Claude waits for catalog'),
      { ...WISH, nativeItemRef: undefined, prompt: 'Claude wants to use mcp__mail__send' },
      { id: 'request-claude-wait' },
      START,
      null,
    );

    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(expect.arrayContaining(['codex-wait', 'claude-wait'])), { timeout: 5000 });
    await later();
    // Before catalog arrives, neither thread files a premature "Wants to run a command" card or alert.
    expect(await d.board()).toEqual({});
    expect(d.alerts).toEqual([]);

    // Releasing catalog re-evaluates pending requests immediately: Codex without nativeId files at once, Claude still waits for its sibling.
    releaseCatalog();
    await online(d);
    await vi.waitFor(async () => {
      expect((await d.board())['Codex waits for catalog']?.summary).toBe('Wants to run a command');
    }, { timeout: 3000 });
    expect((await d.board())['Claude waits for catalog']).toBeUndefined();

    // Case 2: Late non-Claude (ACP) dynamic_tool sibling holds back filing/alerting until the sibling arrives, then alerts as a tool.
    const t3a = await anotherMachine('studio-acp', 'Studio ACP');
    t3a.state.providers = [ACP_PROVIDER];
    const acpRef = { driver: 'acpRegistry', nativeId: 'call-late-99' };
    const acpTurnId = 'provider-turn:provider:acpRegistry:native-turn:provider-instance%3Aagent%3Asess-99%3Aturn%3A1';
    const acpSiblingId = `turn-item:provider:acpRegistry:native-item:${encodeURIComponent('provider-instance:agent:sess-99:tool:call-late-99')}`;
    t3a.asksLeave(
      listed('acp-late', 'ACP late tool', { providerInstanceId: 'agent' }),
      { ...WISH, requestKind: 'command', prompt: 'Run helper tool', runId: 'run:acp-late:1', providerTurnId: acpTurnId, nativeItemRef: acpRef },
      { id: 'request-acp-late' },
      START,
      null,
    );
    const da = await dusk(t3a);
    await online(da);
    await later();
    expect(await da.board()).toEqual({});
    expect(da.alerts).toEqual([]);

    t3a.setSibling('acp-late', {
      id: acpSiblingId, threadId: 'acp-late', runId: 'run:acp-late:1', providerTurnId: acpTurnId,
      type: 'dynamic_tool', toolName: 'send_report', input: { channel: 'ops' }, nativeItemRef: acpRef,
    }, true);
    const acpCard = await vi.waitFor(async () => {
      const found = (await da.board())['ACP late tool'];
      expect(approvalOf(found)?.version).toBeTruthy();
      return found;
    }, { timeout: 5000 });
    expect(acpCard.summary).toBe('Wants to use a tool');
    await vi.waitFor(() => expect(da.alerts).toEqual([acpCard.id]));
    const acpAlert = String(vi.mocked(webpush.sendNotification).mock.calls.at(-1)?.[1] ?? '');
    expect(acpAlert).toContain('Wants to use a tool');
    expect(acpAlert.toLowerCase()).not.toContain('command');
  }, 20_000);

  it('fails closed for ACP/Antigravity/Gemini drivers when the sibling entry is missing, and resolves ACP :tool: siblings from providerTurnId', async () => {
    for (const driver of ['acpRegistry', 'antigravity', 'gemini']) {
      expect(resolvedApprovalKind('command', driver, null)).toBe('other');
      expect(approvalNow(
        { id: 'req-acp', createdAt: at(1), responseCapability: { type: 'live' } },
        { type: 'approval_request', requestId: 'req-acp', requestKind: 'command', prompt: 'Run helper tool', nativeItemRef: { driver, nativeId: 'call-42' } },
        '/work/website',
        null,
      )).toBeNull();
    }

    const acpRef = { driver: 'acpRegistry', nativeId: 'call-missing' };
    const acpTurnId = 'provider-turn:provider:acpRegistry:native-turn:provider-instance%3Aagent%3Asess-7%3Aturn%3A1';
    const t3 = await anotherMachine();
    t3.state.providers = [{ instanceId: 'agent', driver: 'acpRegistry', displayName: 'ACP', enabled: true, status: 'ready', models: [] }];
    t3.asksLeave(
      listed('header', 'Website header', { providerInstanceId: 'agent' }),
      { ...WISH, requestKind: 'command', prompt: 'Run helper tool', runId: 'run:header:1', providerTurnId: acpTurnId, nativeItemRef: acpRef },
      {},
      START,
      null,
    );
    const d = await dusk(t3);
    const found = await shown(d, 10_000);
    expect(found.summary).toBe('Asks for your permission');
    expect((await read(d, found)).approval).toBeNull();
    expect(await press(d, found, { decision: 'accept' }, '0'.repeat(64))).toMatchObject({ status: 409 });
    expect(t3.state.responds).toEqual([]);

    // Adding the real T3 ACP sibling under `<base>:tool:<nativeId>` (without a cached siblingId on the card) resolves cleanly on GET.
    const realAcpId = `turn-item:provider:acpRegistry:native-item:${encodeURIComponent('provider-instance:agent:sess-7:tool:call-missing')}`;
    t3.setSibling('header', {
      id: realAcpId, threadId: 'header', runId: 'run:header:1', providerTurnId: acpTurnId,
      type: 'dynamic_tool', toolName: 'send_report', input: { channel: 'ops' }, nativeItemRef: acpRef,
    }, false);
    expect((await read(d, found)).approval).toMatchObject({
      kind: 'tool', tool: 'send_report', called: 'Run helper tool', fields: [{ name: 'channel', value: 'ops', isCode: true }],
    });
  }, 15_000);

  it('publishes approval.updated before approval-sibling.updated on GET so stale card kind and version refresh even before subscribeThread finishes', async () => {
    const ref = CLAUDE_REF('toolu_01RefreshOnGet000001');
    const sibling = {
      id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', providerTurnId: 'turn-1',
      type: 'dynamic_tool', status: 'running', nativeItemRef: ref,
      toolName: 'mcp__post__send_note', input: { to: 'sam@example.test' },
    };
    const wish = { ...WISH, requestKind: 'command', prompt: 'Claude wants to use mcp__post__send_note', runId: 'run:header:1', providerTurnId: 'turn-1', nativeItemRef: ref };
    const dbPath = database();
    const t3 = await anotherMachine();
    t3.state.providers = [CLAUDE_PROVIDER];
    t3.asksLeave(listed('header', 'Website header'), wish, {}, START, null);

    // Case (a): Card filed without sibling, then Dusk restarts with slowToTell (empty state.approvals) while T3 now has the sibling.
    const d1 = await dusk(t3, dbPath);
    const beforeCard = await shown(d1, 10_000);
    expect(beforeCard.summary).toBe('Asks for your permission');
    await d1.close();

    t3.setSibling('header', sibling, false);
    t3.state.slowToTell = true;
    const d2 = await dusk(t3, dbPath);
    await online(d2);
    expect((await read(d2, beforeCard)).approval).toMatchObject({ kind: 'tool', tool: 'mcp__post__send_note' });
    const refreshedAfterRestart = await vi.waitFor(async () => {
      const c = await card(d2);
      expect(c.summary).toBe('Wants to use a tool');
      return c;
    }, { timeout: 5000 });
    expect(approvalOf(refreshedAfterRestart)?.siblingId).toBe(sibling.id);

    // Case (b): approval_request prompt changes silently on T3 while sibling stays unchanged; GET updates card's stored version.
    const versionBefore = approvalOf(refreshedAfterRestart)!.version;
    t3.changesLeave('header', { prompt: 'Claude wants to use mcp__post__send_note (updated)' });
    expect((await read(d2, refreshedAfterRestart)).approval).toMatchObject({ called: 'Claude wants to use mcp__post__send_note (updated)' });
    await vi.waitFor(async () => {
      expect(approvalOf(await card(d2))?.version).not.toBe(versionBefore);
    }, { timeout: 5000 });
  }, 25_000);

  it('excludes non-action items and empty nativeIds from local history SIBLING_SQL', async () => {
    const ref = CLAUDE_REF('toolu_01RealSiblingOverError');
    const history = ownHistory();
    history.hold(listed('header', 'Website header'), START);
    history.asksLeave(
      'header', 'request-1',
      { ...WISH, requestKind: 'command', prompt: 'Build the website bundle', runId: 'run:header:1', providerTurnId: 'turn-1', nativeItemRef: ref },
      1,
      { id: CLAUDE_ID(ref.nativeId), threadId: 'header', runId: 'run:header:1', providerTurnId: 'turn-1', ordinal: 2, type: 'command_execution', input: LONG_CMD, nativeItemRef: ref },
    );
    // A later non-action item (error) sharing the same nativeId with a higher ordinal must not shadow the real sibling.
    history.putSibling('header', {
      id: 'turn-item:err-9', threadId: 'header', runId: 'run:header:1', providerTurnId: 'turn-1', ordinal: 9,
      type: 'error', status: 'failed', nativeItemRef: ref, failure: { message: 'transient warning' },
    });

    // Empty nativeId must never join two unrelated turn items.
    const emptyRef = { driver: 'claudeAgent', nativeId: '' };
    history.hold(listed('empty-id', 'Empty nativeId'), [said('empty-id-start', 'user', 'Please begin.', 0)]);
    history.asksLeave(
      'empty-id', 'request-empty',
      { ...WISH, requestKind: 'command', prompt: 'Build the website bundle', runId: 'run:empty-id:1', nativeItemRef: emptyRef },
      1,
      { id: 'turn-item:cmd-empty', threadId: 'empty-id', runId: 'run:empty-id:1', ordinal: 2, type: 'command_execution', input: 'echo wrong', nativeItemRef: emptyRef },
    );

    const local = await dusk(null, signUp(database()), history.config);
    await local.sync.syncNow();
    const board = await local.board();
    expect(board['Website header'].summary).toBe('Wants to run a command');
    expect((await read(local, board['Website header'])).approval).toMatchObject({ kind: 'command', words: LONG_CMD });
    expect(board['Empty nativeId'].summary).toBe('Asks for your permission');
    expect((await read(local, board['Empty nativeId'])).approval).toBeNull();
  });

  it('marks file_change omitted when oldStr is empty and newStr is null or absent, and preserves null keys in siblingVersion', async () => {
    const ref = CLAUDE_REF('toolu_01FileEmptyOldStr001');
    const baseReq = { id: 'req-fc', createdAt: at(1), responseCapability: { type: 'live' } };
    const baseEntry = { type: 'approval_request', requestId: 'req-fc', requestKind: 'file-change', prompt: 'Claude wants to edit notes.txt', runId: 'run:1', nativeItemRef: ref };
    const baseSib = { id: CLAUDE_ID(ref.nativeId), type: 'file_change', fileName: 'notes.txt', operation: 'edit', runId: 'run:1', nativeItemRef: ref };

    // oldStr: '' with newStr: null/undefined -> omitted: true
    expect(approvalNow(baseReq, baseEntry, '/work/website', { ...baseSib, diffStr: null, oldStr: '', newStr: null }))
      .toMatchObject({ kind: 'file-change', words: 'notes.txt', change: { diff: null, before: null, after: null, omitted: true } });
    expect(approvalNow(baseReq, baseEntry, '/work/website', { ...baseSib, oldStr: '' }))
      .toMatchObject({ kind: 'file-change', words: 'notes.txt', change: { diff: null, before: null, after: null, omitted: true } });
    // Non-empty oldStr or non-null newStr stay explicit (omitted: false)
    expect(approvalNow(baseReq, baseEntry, '/work/website', { ...baseSib, oldStr: '', newStr: 'added' }))
      .toMatchObject({ change: { diff: null, before: '', after: 'added', omitted: false } });
    expect(approvalNow(baseReq, baseEntry, '/work/website', { ...baseSib, oldStr: 'removed', newStr: null }))
      .toMatchObject({ change: { diff: null, before: 'removed', after: null, omitted: false } });

    // siblingVersion preserves null-valued keys inside dynamic_tool.input (and strips only undefined).
    const vWithoutNull = siblingVersion({ type: 'dynamic_tool', toolName: 'send_note', input: { to: 'sam@example.test' } });
    const vWithNull = siblingVersion({ type: 'dynamic_tool', toolName: 'send_note', input: { to: 'sam@example.test', dryRun: null } });
    const vWithUndefined = siblingVersion({ type: 'dynamic_tool', toolName: 'send_note', input: { to: 'sam@example.test', dryRun: undefined } });
    expect(vWithNull).not.toBe(vWithoutNull);
    expect(vWithUndefined).toBe(vWithoutNull);
  });
});
