import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import { signInOf, type SignInAnswer } from '@dusk/shared/t3-sign-ins';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerFor, SIGNED_OUT } from '../access/asker.js';
import { answerSignIn } from '../t3-host/answer-sign-in.js';
import { HostError, signInItem, UnknownOutcome } from '../t3-host/types.js';
import { anotherMachine, at, cleanUp, database, dusk, later, type Machine } from './fixtures/linked-machine.js';
import { alerts, card, closed, FIELDS, here, online, shown, SIGN_IN, stored, wants, type Dusk } from './fixtures/sign-ins.js';

const pages: AbortController[] = [];
afterEach(async () => {
  for (const page of pages.splice(0)) page.abort();
  await cleanUp();
});

/** Stands for what a person types. Nobody but T3 may have it. */
const TYPED = 'blue-Kettle_94!x';
const SAVE = { type: 'save', secret: TYPED } as const;
const DECLINE = { type: 'decline' } as const;
const NOT_TAKEN = 'T3 on Studio did not take this answer. Open the thread in T3 and answer there.';
const UNKNOWN = 'T3 did not answer, so it is not known whether your answer arrived.';
/** How T3 says that it did not take something. */
const failed = (cause: object) => ({ _tag: 'Exit', exit: { _tag: 'Failure', cause: [cause] } });

/** Gives an answer as the page does that shows the card. */
async function give(d: Dusk, answer: SignInAnswer, asked: object = {}) {
  const { id, metadata } = await card(d);
  const signIn = signInOf({ metadata })!;
  const { status, body } = await d.call('POST', `/cards/${encodeURIComponent(id)}/sign-in`, { signInId: signIn.id, mark: signIn.form?.mark ?? 'a'.repeat(64), answer, ...asked });
  return { status, error: body.error as string | undefined, mayHaveArrived: body.mayHaveArrived as boolean | undefined, isOver: body.isOver as boolean | undefined };
}

/** Another machine whose agent waits for a sign-in, and the inbox that shows its card. */
async function waiting(entry: object = SIGN_IN, prepare: (t3: Machine) => void = () => {}) {
  const t3 = await anotherMachine();
  const { id } = wants(t3, entry);
  prepare(t3);
  const d = await dusk(t3);
  await shown(d);
  return { t3, d, id };
}

/** Opens a page, which hears all news from now on. Returns where the server is. */
async function open(d: Dusk, hears: (part: string) => void) {
  const page = new AbortController();
  pages.push(page);
  const origin = await d.app.listen({ port: 0, host: '127.0.0.1' });
  const stream = await fetch(`${origin}/api/events`, { signal: page.signal });
  void (async () => { for await (const part of stream.body!.pipeThrough(new TextDecoderStream())) hears(part); })().catch(() => undefined);
  return origin;
}

describe('An answer to a sign-in, over the link', () => {
  it('goes to T3 as it was typed, but for blanks around it, and closes the card', async () => {
    const { t3, d, id } = await waiting();
    expect(await give(d, { type: 'save', secret: ` ${TYPED}\n` })).toMatchObject({ status: 200 });
    expect(t3.state.given).toEqual([{ threadId: 'build', turnItemId: id, answer: SAVE }]);
    expect([t3.state.answers, t3.state.responds]).toEqual([[], []]);
    expect(await closed(d)).toEqual({ note: 'saved_in_dusk', signIn: { id, kind: 'secret', label: 'Northwind packages' } });
    await later();
    expect(d.asks()).toEqual({ [`build/${id}`]: 'saved_in_dusk' });
    expect((await d.call('GET', '/snapshot')).body.recentAudit[0]).toMatchObject({
      action: 't3_sign_in_answered', summary: 'Saved in T3: Build: Sign-in: Northwind packages', detail: null });
    expect(alerts()).toHaveLength(1);
  });

  it('gives each value by the name of its field, and leaves out one that was not filled in', async () => {
    const { t3, d } = await waiting({ ...SIGN_IN, fields: FIELDS });
    const wrong: Record<string, string>[] = [{ user: 'ann@example.com' }, { user: 'ann@example.com', password: ' ' }, { user: 'ann@example.com', password: TYPED, size: 'L' }, {}];
    for (const values of wrong) {
      expect(await give(d, { type: 'save', values })).toMatchObject({ status: 400, error: 'A field that T3 needs is still empty.' });
    }
    expect(await give(d, SAVE)).toMatchObject({ status: 400 });
    expect(t3.state.given).toEqual([]);
    expect(await give(d, { type: 'save', values: { user: 'ann@example.com ', password: TYPED, team: ' ' } })).toMatchObject({ status: 200 });
    expect(t3.state.given.map(({ answer }) => answer)).toEqual([{ type: 'save', values: { user: 'ann@example.com', password: TYPED } }]);
  });

  it('gives a value also by a name that means something in JavaScript', async () => {
    const { t3, d } = await waiting({ ...SIGN_IN, fields: [{ name: 'constructor', label: 'Name' }, { name: 'prototype', label: 'Type' }] });
    const values = { constructor: 'ann', prototype: TYPED };
    expect(await give(d, { type: 'save', values })).toMatchObject({ status: 200 });
    expect(t3.state.given.map(({ answer }) => answer)).toEqual([{ type: 'save', values }]);
  });

  it('can be that the person gives nothing', async () => {
    const { t3, d, id } = await waiting({ ...SIGN_IN, fields: FIELDS });
    expect(await give(d, DECLINE)).toMatchObject({ status: 200 });
    expect(t3.state.given.map(({ answer }) => answer)).toEqual([DECLINE]);
    expect(await closed(d)).toMatchObject({ note: 'declined_in_dusk' });
    expect(d.asks()).toEqual({ [`build/${id}`]: 'declined_in_dusk' });
    expect((await d.call('GET', '/snapshot')).body.recentAudit[0].summary).toBe('Declined: Build: Sign-in: Northwind packages');
  });

  it('is told as given here also when T3 tells the thread before it answers, and after T3 was away', async () => {
    const { t3, d, id } = await waiting();
    let tells = () => {};
    t3.state.says = new Promise((resolve) => { tells = resolve; });
    const sent = give(d, SAVE);
    expect(await closed(d)).toMatchObject({ note: 'saved_in_t3' });
    tells();
    expect(await sent).toMatchObject({ status: 200 });
    expect(await closed(d)).toMatchObject({ note: 'saved_in_dusk' });
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 8000 });
    await online(d);
    await later();
    expect([(await closed(d)).note, d.asks()]).toEqual(['saved_in_dusk', { [`build/${id}`]: 'saved_in_dusk' }]);
  }, 20_000);

  it('goes out once when it is pressed twice', async () => {
    const { t3, d } = await waiting();
    let tells = () => {};
    t3.state.says = new Promise((resolve) => { tells = resolve; });
    const first = give(d, SAVE);
    await vi.waitFor(() => expect(t3.state.given).toHaveLength(1));
    const { id } = await card(d);
    expect((await d.call('POST', `/cards/${encodeURIComponent(id)}/sign-in`, { signInId: 'any', mark: 'a'.repeat(64), answer: DECLINE })))
      .toMatchObject({ status: 409, body: { error: 'Another answer to this card is on its way.' } });
    tells();
    expect(await first).toMatchObject({ status: 200 });
    expect(await give(d, SAVE)).toMatchObject({ status: 409, error: 'This was already saved.' });
    expect(t3.state.given).toHaveLength(1);
  });

  it.each([
    ['the text', { reason: 'Something else.' }], ['the page', { url: 'https://signin.example.org/device' }], ['the label', { label: 'Contoso packages' }],
    ['who gets it', { delivery: 'file' }], ['the fields', { fields: FIELDS }],
  ])('does not go out when T3 asks for something else by now: %s', async (_what, change) => {
    const { t3, d } = await waiting();
    const before = signInOf(await card(d))!;
    t3.rewants('build', (entry) => ({ ...entry, ...change }));
    expect(await give(d, SAVE)).toMatchObject({ status: 409, error: 'T3 changed what it asks for. Read it again, then answer.', isOver: true });
    expect(t3.state.given).toEqual([]);
    // The card has the new words by then, and takes an answer to those.
    expect(signInOf(await card(d))?.form?.mark).not.toBe(before.form!.mark);
    expect(await give(d, 'fields' in change ? DECLINE : SAVE)).toMatchObject({ status: 200 });
  });

  it('does not go out for another request than the one on the card', async () => {
    const { t3, d } = await waiting();
    expect(await give(d, SAVE, { signInId: 'turn-item:other' })).toMatchObject({ status: 409 });
    expect(await give(d, SAVE, { mark: 'b'.repeat(64) })).toMatchObject({ status: 409 });
    expect(t3.state.given).toEqual([]);
  });

  it.each([['saved', 'saved_in_t3', 'This was already saved in T3.'], ['declined', 'declined_in_t3', 'This was already declined in T3.'],
    ['cancelled', 't3_request_withdrawn', 'T3 stopped asking for this before it got an answer.']] as const)(
    'does not go out once it was %s in T3, and the card says so', async (how, note, error) => {
      const { t3, d } = await waiting();
      t3.wantsNoMore('build', how, { quietly: true });
      expect(await give(d, SAVE)).toMatchObject({ status: 409, error, isOver: true });
      expect(t3.state.given).toEqual([]);
      expect(await closed(d)).toMatchObject({ note });
      expect(await give(d, SAVE)).toMatchObject({ status: 409, error, isOver: true });
      // Nor does it once somebody opened the card again.
      d.store.updateCardStatus((await card(d)).id, 'open');
      expect(await give(d, SAVE)).toMatchObject({ status: 409, error, isOver: true });
      expect(t3.state.given).toEqual([]);
    });

  it.each([['before it goes out', 0], ['as T3 refuses it', 1]] as const)('closes the card when T3 has the request no more, %s', async (_when, count) => {
    const { t3, d, id } = await waiting();
    const gone = { status: 409, error: 'T3 no longer waits for this.', mayHaveArrived: undefined, isOver: true };
    if (count) t3.state.refuses = () => { t3.forgets('build'); return 'not_found'; };
    else t3.forgets('build');
    expect(await give(d, SAVE)).toEqual(gone);
    expect(t3.state.given).toHaveLength(count);
    expect(await closed(d)).toEqual({ note: 't3_request_completed', signIn: { id, kind: 'secret', label: 'Northwind packages' } });
    // T3's list named it last, and that is older news.
    t3.send({ kind: 'thread.updated', sequence: ++t3.state.sequence, location: 'active', thread: t3.rows.get('build') });
    await later();
    expect((await card(d)).status).toBe('done');
    expect(await give(d, SAVE)).toEqual(gone);
  });

  it('stays open for one that T3 has in a form that nobody here can read', async () => {
    const { t3, d } = await waiting();
    t3.rewants('build', ({ secretStatus: _gone, ...entry }) => entry as never);
    expect(await give(d, SAVE)).toEqual({ status: 409, error: NOT_TAKEN, mayHaveArrived: undefined, isOver: undefined });
    // So it does for one of another thread, which T3 never gives by itself.
    t3.rewants('build', (entry) => ({ ...entry, secretStatus: 'pending', threadId: 'other' }));
    expect(await give(d, SAVE)).toMatchObject({ status: 409, error: NOT_TAKEN });
    await later();
    expect([(await card(d)).status, t3.state.given]).toEqual(['open', []]);
  });

  it('does not go into a thread that was archived meanwhile', async () => {
    const { t3, d } = await waiting();
    t3.hold({ ...t3.rows.get('build')!, archivedAt: at(20) });
    expect(await give(d, SAVE)).toMatchObject({ status: 403 });
    // T3 always says how a thread stands. Where it does not, nothing goes out either.
    t3.state.hidesThread = true;
    expect(await give(d, SAVE)).toMatchObject({ status: 403, error: 'Thread unavailable.' });
    expect(t3.state.given).toEqual([]);
  });

  it('does not go out for a browser that was signed out while T3 was asked', async () => {
    const { t3, d } = await waiting();
    const found = await card(d);
    const signIn = signInOf(found)!;
    await expect(new Promise((resolve, reject) => answerFor(() => false, () => {
      d.environments.answerSignIn(found, { signInId: signIn.id, mark: signIn.form!.mark, answer: SAVE }).then(resolve, reject);
    }))).rejects.toThrow(SIGNED_OUT);
    expect(t3.state.given).toEqual([]);
  });

  it('says that T3 did not take it, and leaves the card open', async () => {
    const { t3, d } = await waiting();
    const STOPPED = 'The agent that asked has stopped, so it takes no answer any more.';
    t3.state.refuses = 'store_failed';
    expect(await give(d, SAVE)).toEqual({ status: 409, error: NOT_TAKEN, mayHaveArrived: undefined, isOver: undefined });
    t3.state.refuses = 'agent_stopped';
    expect(await give(d, SAVE)).toMatchObject({ status: 409, error: STOPPED, isOver: true });
    // T3 can name more than one thing that went wrong, and not say of each what it was.
    const wrong = (error: object) => ({ _tag: 'Fail', error });
    for (const cause of [[wrong({}), wrong({ reason: 'agent_stopped' })], [wrong({ message: ' ', reason: 'agent_stopped' })], [wrong({ message: '' }), wrong({ reason: 'agent_stopped' })]]) {
      t3.state.quotes = () => ({ _tag: 'Exit', exit: { _tag: 'Failure', cause } });
      expect(await give(d, SAVE)).toMatchObject({ status: 409, error: STOPPED });
    }
    t3.state.quotes = null;
    // Somebody answered in T3 at the same moment.
    t3.state.refuses = () => { t3.wantsNoMore('build', 'declined', { quietly: true }); return 'already_answered'; };
    expect((await card(d)).status).toBe('open');
    expect(await give(d, SAVE)).toMatchObject({ status: 409, error: 'This was already declined in T3.' });
    expect(await closed(d)).toMatchObject({ note: 'declined_in_t3' });
  });

  it('says that it is not known whether it arrived when T3 does not answer, and then goes by what T3 says', async () => {
    const { t3, d } = await waiting();
    t3.state.loses = true;
    const unknown = { status: 503, error: UNKNOWN, mayHaveArrived: true, isOver: undefined };
    expect(await give(d, SAVE)).toEqual(unknown);
    expect((await card(d)).status).toBe('open');
    t3.state.loses = false;
    await online(d);
    // T3 takes this one, and the connection breaks before it says so.
    t3.state.says = null;
    expect(await give(d, SAVE)).toEqual(unknown);
    expect(await closed(d)).toMatchObject({ note: 'saved_in_t3' });
    expect(t3.state.given).toHaveLength(1);
  }, 20_000);

  it('counts as not known when T3 breaks off without a reason, unless T3 still waits or has another answer', async () => {
    const asked = signInItem.parse({ id: 'item-1', type: 'secret_request', secretStatus: 'pending', ...SIGN_IN });
    /** What the person reads, and what the card hears. `state` is what T3 says of the request afterwards, when it can be asked. */
    const send = async (answer: SignInAnswer, state?: string, said?: string) => {
      const heard: unknown[] = [];
      const error = await answerSignIn({ machine: 'Studio', threadId: 'build', id: asked.id, mark: asked.form!.mark,
        news: (event) => { heard.push(event.type === 'sign-in.updated' ? event.item.state : event.type); }, adapter: {
          signIn: async () => { if (!state) throw new HostError('Studio is away.', 503); return { ...asked, state }; },
          answerSignIn: async (_threadId, _itemId, decide) => { decide(asked); throw new HostError('T3 refused the request.', 502, said); },
        } }, answer).catch((error: unknown) => error);
      return [error instanceof UnknownOutcome, (error as Error).message, ...heard];
    };
    expect(await send(SAVE)).toEqual([true, UNKNOWN]);
    expect(await send(SAVE, undefined, 'store_failed')).toEqual([false, NOT_TAKEN]);
    expect(await send(SAVE, 'pending')).toEqual([false, NOT_TAKEN]);
    // Nobody can say whose answer it is that T3 has.
    expect(await send(SAVE, 'saved')).toEqual([true, UNKNOWN, 'saved']);
    expect(await send(DECLINE, 'declined')).toEqual([true, UNKNOWN, 'declined']);
    expect(await send(SAVE, 'declined')).toEqual([false, 'This was already declined in T3.', 'declined']);
    expect(await send(SAVE, 'saved', 'already_answered')).toEqual([false, 'This was already saved in T3.', 'saved']);
  });

  it('is not kept for a machine that is away', async () => {
    const { t3, d } = await waiting();
    t3.state.away = true;
    t3.drop();
    await vi.waitFor(async () => expect((await d.feed()).environments[0].status).not.toBe('online'), { timeout: 8000 });
    expect(await give(d, SAVE)).toMatchObject({ status: 503, error: 'Studio cannot be reached right now.', mayHaveArrived: undefined });
    t3.state.away = false;
    await online(d);
    await later();
    expect(t3.state.given).toEqual([]);
    expect((await card(d)).status).toBe('open');
  }, 20_000);
});

describe('What takes no answer to a sign-in from here', () => {
  it('is a machine that may only be read', async () => {
    const { t3, d } = await waiting(SIGN_IN, ({ session }) => { session.scopes = ['orchestration:read']; });
    const signIn = signInOf(await card(d));
    expect([signIn?.kept, signIn?.form, signIn?.words?.isWhole]).toEqual(['read_only', undefined, true]);
    expect(await give(d, SAVE)).toMatchObject({ status: 403, error: 'Studio can be read, but not answered. Open Settings, Connections to allow replies.' });
    expect(t3.state.given).toEqual([]);
  });

  it.each([
    ['a page that is none', { url: 'javascript:alert(1)' }], ['a field that is new here', { fields: [{ name: 'user', kind: 'something new' }] }],
    ['a way to the agent that is new here', { delivery: 'letter' }], ['two fields of one name', { fields: [FIELDS[0], FIELDS[0]] }],
    ['a name that no request can have', { fields: [{ name: '__proto__', label: 'Name' }] }], ['a name without an end', { fields: [{ name: 'n'.repeat(101), label: 'Name' }] }],
    ['a label without an end', { fields: [{ name: 'user', label: 'Name '.repeat(61) }] }], ['a hint without an end', { placeholder: 'Paste it. '.repeat(31) }],
    ['a name that is cut', { label: 'Northwind '.repeat(31) }], ['a reason whose middle is cut', { reason: 'The build needs it. '.repeat(1300) }],
  ])('is a request with %s, since not all of it can be shown', async (_what, change) => {
    const { t3, d } = await waiting({ ...SIGN_IN, ...change });
    const signIn = signInOf(await card(d));
    expect([signIn?.kept, signIn?.form, signIn?.words?.isWhole]).toEqual([undefined, undefined, false]);
    expect(await give(d, SAVE)).toMatchObject({ status: 409 });
    expect(t3.state.given).toEqual([]);
  });

  it('is no request of which only long runs of blanks are shortened', () => {
    const { form, words } = signInItem.parse({ id: 'item-1', type: 'secret_request', secretStatus: 'pending', ...SIGN_IN, reason: `The build needs it.${' '.repeat(5000)}Thank you.` });
    expect([words.isWhole, Boolean(form), words.reason.length]).toEqual([true, true, 229]);
  });

  it('is a machine to connect', async () => {
    const { t3, d } = await waiting({ type: 'link_request', reason: 'The tests need it.', hint: 'build server' });
    const signIn = signInOf(await card(d));
    expect([signIn?.kept, signIn?.form]).toEqual([undefined, undefined]);
    expect(await give(d, SAVE)).toMatchObject({ status: 404 });
    expect(t3.state.given).toEqual([]);
  });

  it('is this computer without a link to its own T3, or with one that only reads', async () => {
    const alone = await here();
    expect(signInOf(await card(alone.d))).toMatchObject({ kept: 'not_connected', words: { isWhole: true } });
    expect(signInOf(await card(alone.d))?.form).toBeUndefined();
    expect(await give(alone.d, SAVE)).toMatchObject({ status: 409, error: 'T3 takes no answer to this from here. Answer it in T3, or connect this device in Connections.' });
    const reads = await here(SIGN_IN, true, ['orchestration:read']);
    await vi.waitFor(async () => expect(signInOf(await card(reads.d))).toMatchObject({ kept: 'read_only' }), { timeout: 5000 });
    expect(await give(reads.d, SAVE)).toMatchObject({ status: 409, error: 'T3 takes no answer to this from here. Answer it in T3, or allow answers in Connections.' });
    expect([alone.t3.state.given, reads.t3.state.given]).toEqual([[], []]);
  });
});

describe('A sign-in on this computer that its history reader found', () => {
  it('is answered over the link, and stays closed once the reader sees that', async () => {
    const { t3, history, wanted, d } = await here(SIGN_IN, true);
    await vi.waitFor(async () => expect(signInOf(await card(d))?.form).toBeTruthy(), { timeout: 5000 });
    expect(await give(d, SAVE)).toMatchObject({ status: 200 });
    expect(t3.state.given).toEqual([{ threadId: 'build', turnItemId: wanted.id, answer: SAVE }]);
    expect(await closed(d)).toMatchObject({ note: 'saved_in_dusk' });
    history.change(`UPDATE orchestration_v2_projection_turn_items SET status = 'completed', payload_json = json_set(payload_json, '$.secretStatus', 'saved')`);
    await d.sync.syncNow(false);
    expect(await closed(d)).toMatchObject({ note: 'saved_in_dusk' });
    expect(Object.values(await d.board())).toHaveLength(1);
  });

  it('says that T3 is away while the link is, and keeps its fields where they are', async () => {
    const { t3, d } = await here(SIGN_IN, true);
    const now = async () => { const { form, isAway } = signInOf(await card(d))!; return { mark: form?.mark, isAway }; };
    await vi.waitFor(async () => expect((await now()).mark).toBeTruthy(), { timeout: 5000 });
    const { mark } = await now();
    expect(await now()).toEqual({ mark, isAway: undefined });
    let heard = '';
    await open(d, (part) => { heard += part; });
    t3.state.away = true;
    t3.drop();
    // A page that is open hears of it by itself.
    await vi.waitFor(() => expect(heard).toContain('"isAway":true'), { timeout: 8000 });
    expect(await now()).toEqual({ mark, isAway: true });
    expect(await give(d, SAVE)).toMatchObject({ status: 503, error: 'Studio cannot be reached right now.', mayHaveArrived: undefined, isOver: undefined });
    t3.state.away = false;
    // The fields stay all the time. What a person typed would go with them.
    const marks = new Set<string | undefined>();
    await vi.waitFor(async () => {
      const { mark: still, isAway } = await now();
      marks.add(still);
      expect(isAway).toBeUndefined();
    }, { timeout: 15_000, interval: 5 });
    await later();
    expect([...marks, (await now()).mark]).toEqual([mark, mark]);
    expect(await give(d, SAVE)).toMatchObject({ status: 200 });
    expect(t3.state.given).toHaveLength(1);
  }, 30_000);

  it('says so too when T3 is away as this app starts', async () => {
    const { t3, history, d } = await here(SIGN_IN, true);
    await d.close();
    t3.state.away = true;
    const again = await dusk(null, d.dbPath, history.config);
    await again.sync.syncNow(false);
    const signIn = signInOf(await card(again))!;
    expect([signIn.words?.reason, signIn.form, signIn.kept, signIn.isAway]).toEqual([expect.stringContaining('read the packages'), undefined, undefined, true]);
  }, 30_000);
});

describe('What a person types for a sign-in', () => {
  /** All that the server writes and says from now on: on the screen, in its log, and to a page that is open. */
  async function listensTo(d: Dusk) {
    const heard: string[] = [];
    const keep = (text: unknown) => { heard.push(String(text)); return true; };
    vi.spyOn(process.stdout, 'write').mockImplementation(keep as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(keep as never);
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args) => { keep(inspect(args, { depth: 9 })); });
    // The log goes to a stream of its own, whatever its level.
    d.app.log.level = 'trace';
    const log = Object.getOwnPropertySymbols(d.app.log).map((symbol) => (d.app.log as never)[symbol] as { write?: unknown } | null).find((one) => typeof one?.write === 'function')!;
    log.write = keep;
    const origin = await open(d, keep);
    return { heard, post: async (id: string, body: string, type = 'application/json') => {
      const res = await fetch(`${origin}/api/cards/${encodeURIComponent(id)}/sign-in`, { method: 'POST', body, headers: { 'Content-Type': type } });
      const text = await res.text();
      keep(text);
      return [res.status, (JSON.parse(text) as { error?: string }).error];
    } };
  }

  it('is nowhere but in T3, whatever became of it', async () => {
    const { t3, d, id } = await waiting();
    const { heard, post } = await listensTo(d);
    const found = await card(d);
    const body = (answer: unknown = SAVE, mark = signInOf(found)!.form!.mark) => JSON.stringify({ signInId: id, mark, answer });
    const UNREAD = 'This could not be read, so nothing was sent.';
    // What cannot be read, what is not taken, and what gets lost on its way.
    expect(await post(found.id, `{"answer":{"type":"save","secret":"${TYPED}`)).toEqual([400, UNREAD]);
    expect(await post(found.id, TYPED)).toEqual([400, UNREAD]);
    expect(await post(found.id, body(), 'text/html')).toEqual([415, UNREAD]);
    expect(await post(found.id, body({ type: 'save', secret: TYPED, [TYPED]: 1 }))).toEqual([400, UNREAD]);
    expect(await post(found.id, body({ type: 'save', secret: TYPED.repeat(10_000) }))).toEqual([413, 'This is too long to send from here. Open the thread in T3 and answer there.']);
    expect(await post('another-card', body())).toEqual([404, 'This card asks for nothing that can be given here.']);
    expect(await post(found.id, body({ type: 'save', values: { [TYPED]: TYPED } }))).toEqual([400, 'A field that T3 needs is still empty.']);
    expect(await post(found.id, body(SAVE, 'b'.repeat(64)))).toEqual([409, 'T3 changed what it asks for. Read it again, then answer.']);
    t3.state.refuses = 'store_failed';
    expect(await post(found.id, body())).toEqual([409, NOT_TAKEN]);
    // T3's own words can repeat it letter by letter: in a refusal, in a fault, and in one that ends the connection.
    for (const [quotes, status] of [
      [(given: string) => failed({ _tag: 'Fail', error: { _tag: 'SecretRequestError', message: `Cannot keep ${given}`, reason: `Cannot keep ${given}` } }), 409],
      [(given: string) => failed({ _tag: 'Die', defect: `Expected a key, got ${given}` }), 409],
      [(given: string) => ({ _tag: 'Defect', defect: `Cannot read ${given}` }), 503],
    ] as const) {
      Object.assign(t3.state, { refuses: null, quotes });
      expect(await post(found.id, body())).toEqual([status, status === 409 ? NOT_TAKEN : UNKNOWN]);
      await online(d);
    }
    Object.assign(t3.state, { quotes: null, loses: true });
    expect((await post(found.id, body()))[0]).toBe(503);
    t3.state.loses = false;
    await online(d);
    vi.spyOn(d.store, 'recordAudit').mockImplementationOnce(() => { throw new Error('The disk is full'); });
    expect((await post(found.id, body()))[0]).toBe(200);
    expect((await post(found.id, body()))[0]).toBe(409);
    await d.call('GET', '/threads/build/timeline');
    await later();

    // T3 got it five times, and what was heard here is no empty noise.
    expect(t3.state.given.map(({ answer }) => answer)).toEqual(Array(5).fill(SAVE));
    for (const text of ['read the packages', 'The disk is full', 'saved_in_dusk']) expect(heard.join('\n')).toContain(text);
    await isNowhere(d, heard);
  }, 30_000);

  it('is nowhere either when T3 repeats it in a refusal that comes too late', async () => {
    const { t3, d, id } = await waiting();
    const { heard, post } = await listensTo(d);
    const found = await card(d);
    let tells = () => {};
    Object.assign(t3.state, { says: new Promise<void>((resolve) => { tells = resolve; }),
      quotes: (given: string) => failed({ _tag: 'Fail', error: { _tag: 'SecretRequestError', message: `Cannot keep ${given}` } }) });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sent = post(found.id, JSON.stringify({ signInId: id, mark: signInOf(found)!.form!.mark, answer: SAVE }));
    await vi.waitFor(() => expect(t3.state.given).toHaveLength(1));
    vi.advanceTimersByTime(8000);
    vi.useRealTimers();
    expect(await sent).toEqual([503, UNKNOWN]);
    tells();
    await later();
    // It is still open, and T3 got nothing a second time.
    expect([(await card(d)).status, t3.state.given.length]).toEqual(['open', 1]);
    await isNowhere(d, heard);
  }, 20_000);

  /** Looks for it in all that was heard, in everything that this computer keeps, and in what a page gets now. */
  async function isNowhere(d: Dusk, heard: string[]) {
    const folder = path.dirname(d.dbPath);
    const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
      .map((one) => readFileSync(path.join(one.parentPath, one.name), 'latin1'));
    expect(files.join('')).toContain('Sign-in: Northwind packages');
    for (const [where, text] of Object.entries({ heard: heard.join('\n'), stored: stored(d), files: files.join(''), alerts: alerts().join(''),
      snapshot: JSON.stringify(await d.call('GET', '/snapshot')), feed: JSON.stringify(await d.feed()) })) {
      const found = text.indexOf(TYPED);
      expect(found < 0 ? null : text.slice(Math.max(0, found - 200), found), where).toBeNull();
    }
  }
});

describe('The mark of a sign-in', () => {
  const entry = { id: 'item-1', type: 'secret_request', secretStatus: 'pending', ...SIGN_IN, fields: FIELDS };
  const mark = (change: object = {}) => signInItem.parse({ ...entry, ...change }).form?.mark;

  it('is the same in whatever order T3 sends the parts, and after more news of it', () => {
    const turned = (part: object) => Object.fromEntries(Object.entries(part).reverse());
    expect(mark()).toMatch(/^[a-f0-9]{64}$/);
    expect(signInItem.parse(turned({ ...entry, fields: FIELDS.map(turned) })).form?.mark).toBe(mark());
    expect(mark({ updatedAt: at(30), startedAt: at(1), runId: 'run-2', delivery: null, fields: FIELDS.map((one) => ({ placeholder: null, ...one })) })).toBe(mark());
  });

  it('is another one for each thing that a person reads or that T3 does with it', () => {
    const others = [{ id: 'item-2' }, { label: 'Northwind package' }, { reason: SIGN_IN.reason + '.' }, { url: SIGN_IN.url + '1' }, { url: undefined }, { placeholder: 'Paste' },
      { delivery: 'file' }, { fields: undefined }, { fields: [...FIELDS].reverse() }, { fields: FIELDS.slice(1) },
      ...[{ name: 'mail' }, { label: 'Email' }, { secret: true }, { optional: true }, { placeholder: 'you' }].map((change) => ({ fields: [{ ...FIELDS[0], ...change }, ...FIELDS.slice(1)] }))];
    expect(new Set([mark(), ...others.map((change) => mark(change))]).size).toBe(others.length + 1);
  });

  it('comes with the word of who can read what is typed', () => {
    const readable = (change: object) => signInItem.parse({ ...entry, fields: undefined, ...change }).form?.isReadable;
    expect([readable({}), readable({ delivery: 'file' }), readable({ fields: FIELDS })]).toEqual([false, true, true]);
  });
});
