import { signInOf } from '@dusk/shared/t3-sign-ins';
import { afterEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { codeIn, withoutCodes } from '../t3-host/sign-ins.js';
import { anotherMachine, at, cleanUp, database, dusk, later, listed, ownHistory, pair, said, type Machine } from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

const PAGE = 'https://signin.example.com/device?flow=k3v9q2';
const CODE = 'QCFK-7WBX';
const REASON = `The build needs to read the packages.\n\nOpen ${PAGE} and enter the code **${CODE}**. It lasts *ten minutes*.`;
const SIGN_IN = { label: 'Northwind packages', reason: REASON, url: PAGE, placeholder: 'Paste the key' };
const FIELDS = [{ name: 'user', label: 'Email address', secret: false }, { name: 'password', label: 'Password' },
  { name: 'team', label: 'Team', placeholder: 'northwind', secret: false, optional: true }];
/** Has the shape of a key, and is none. */
const TOKEN = 'sk-ant-api03-' + 'a1B2c3D4'.repeat(6);
/** None of these may be kept anywhere. */
const PRIVATE = [PAGE, 'k3v9q2', CODE, 'read the packages'];

/** A thread whose agent waits for a sign-in. */
const wants = (t3: Machine, entry: object = SIGN_IN) => t3.wants(listed('build', 'Build'), entry, [said('start', 'user', 'Please begin.', 0)]);
const card = async (d: Dusk) => (await d.board()).Build;
/** Waits until the card says what is asked for. */
const shown = (d: Dusk) => vi.waitFor(async () => {
  const found = await card(d);
  expect(signInOf(found)?.words).toBeTruthy();
  return found;
}, { timeout: 5000 });
/** Waits until the card is closed, and returns why, and what it still says. */
const closed = (d: Dusk) => vi.waitFor(async () => {
  const found = await card(d);
  expect(found?.status).toBe('done');
  return { note: found.resolutionNote, signIn: signInOf(found) };
}, { timeout: 5000 });
/** All that the inbox has in its database, as one text. */
const stored = ({ store: { db } }: Dusk) => JSON.stringify((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[])
  .map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all()));
/** What the alerts said on the phone. */
const alerts = () => vi.mocked(webpush.sendNotification).mock.calls.map(([, payload]) => String(payload));
const online = (d: Dusk) => vi.waitFor(async () => expect((await d.feed()).environments[0].status).toBe('online'), { timeout: 8000 });

describe('A sign-in that T3 asks for, over the link', () => {
  it('shows all that T3 has of it, and its line and its alert say what it is for', async () => {
    const t3 = await anotherMachine();
    const { id } = wants(t3, { ...SIGN_IN, fields: FIELDS });
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found).toMatchObject({ kind: 'auth_grant', priority: 'urgent', status: 'open', title: 'Build: Sign-in: Northwind packages',
      summary: 'Sign-in: Northwind packages', body: 'Sign-in: Northwind packages' });
    expect(signInOf(found)).toEqual({ id, kind: 'secret', label: 'Northwind packages', words: { reason: REASON, url: PAGE, code: CODE, isWhole: true, fields: [
      { name: 'user', label: 'Email address', placeholder: null, isHidden: false, isOptional: false },
      { name: 'password', label: 'Password', placeholder: null, isHidden: true, isOptional: false },
      { name: 'team', label: 'Team', placeholder: 'northwind', isHidden: false, isOptional: true },
    ] } });
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    expect(alerts()[0]).toContain('Sign-in: Northwind packages');
    for (const text of PRIVATE) expect(alerts()[0]).not.toContain(text);
  });

  it('keeps neither its link nor its code nor its words, also when they are in its label', async () => {
    const t3 = await anotherMachine();
    wants(t3, { ...SIGN_IN, label: `Northwind at ${PAGE} with ${CODE}` });
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found.summary).toBe('Sign-in: Northwind at [sign-in link] with [code redacted]');
    await vi.waitFor(() => expect(alerts()).toHaveLength(1));
    for (const text of PRIVATE) {
      expect(stored(d)).not.toContain(text);
      expect(alerts()[0]).not.toContain(text);
    }
    t3.wantsNoMore('build', 'saved');
    await closed(d);
    for (const text of PRIVATE) expect(stored(d) + JSON.stringify(await d.board())).not.toContain(text);
  });

  it('has one value to enter when the agent names no fields', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    expect(signInOf(await shown(d))?.words?.fields).toEqual([
      { name: null, label: 'Northwind packages', placeholder: 'Paste the key', isHidden: true, isOptional: false }]);
  });

  it('says that something is missing when it cannot show a link or a field', async () => {
    const t3 = await anotherMachine();
    const d = await dusk(t3);
    await online(d);
    for (const [entry, words] of [
      [{ url: 'javascript:alert(1)' }, { url: null, isWhole: false }],
      [{ url: 'https://signin.example.com:pass@elsewhere.example/' }, { url: null, isWhole: false }],
      [{ fields: [{ name: 'user', kind: 'something new' }] }, { fields: [], isWhole: false }],
      [{ fields: [{ name: 'user', label: 'User of [masked:token]' }] }, { isWhole: false }],
      [{ fields: [{ name: 'key', label: 'Key', placeholder: TOKEN }] }, { fields: [{ placeholder: '[masked:token]' }], isWhole: false }],
      [{ fields: undefined, placeholder: TOKEN }, { fields: [{ placeholder: '[masked:token]' }], isWhole: false }],
      [{ url: undefined }, { url: null, isWhole: true }],
    ] as const) {
      const row = wants(t3, { ...SIGN_IN, ...entry, id: `turn-item:asked:${Math.random()}` });
      t3.send(t3.updated(t3.rows.get('build')!));
      await vi.waitFor(async () => expect(signInOf(await card(d))).toMatchObject({ id: row.id, words }), { timeout: 5000 });
      t3.wantsNoMore('build', 'saved');
      await vi.waitFor(async () => expect((await card(d)).status).toBe('done'));
    }
  });

  it('asks T3 for the words when the thread itself does not bring them', async () => {
    const t3 = await anotherMachine();
    t3.state.leavesOut = true;
    wants(t3);
    const d = await dusk(t3);
    expect((await shown(d)).summary).toBe('Sign-in: Northwind packages');
    expect(d.alerts).toHaveLength(1);
  });

  it('asks again with the next news of the thread when T3 did not say', async () => {
    const t3 = await anotherMachine();
    Object.assign(t3.state, { leavesOut: true, failEntries: 1 });
    wants(t3);
    const d = await dusk(t3);
    await online(d);
    await vi.waitFor(() => expect(t3.state.failEntries).toBe(0));
    t3.send(t3.updated({ ...t3.rows.get('build')!, itemCount: 3 }));
    expect((await shown(d)).summary).toBe('Sign-in: Northwind packages');
  });

  it('stays open while the agent writes on, and when T3 reads the thread anew', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const { id } = await shown(d);
    t3.messages.get('build')!.push(said('news', 'assistant', 'Still waiting for the sign-in.', 30));
    t3.state.leavesOut = true;
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 8000 });
    await online(d);
    await later();
    expect(await card(d)).toMatchObject({ id, status: 'open' });
    expect(signInOf(await card(d))?.words?.url).toBe(PAGE);
    expect(d.alerts).toEqual([id]);
  });

  it.each([['saved', 'saved_in_t3'], ['declined', 'declined_in_t3'], ['cancelled', 't3_request_withdrawn']] as const)(
    'closes once it was %s in T3, and says so', async (how, note) => {
      const t3 = await anotherMachine();
      const { id } = wants(t3);
      const d = await dusk(t3);
      await shown(d);
      t3.wantsNoMore('build', how);
      expect(await closed(d)).toEqual({ note, signIn: { id, kind: 'secret', label: 'Northwind packages' } });
    });

  it('learns how it ended when T3 says no more than that it does not wait', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    await shown(d);
    t3.wantsNoMore('build', 'declined', { listOnly: true });
    await vi.waitFor(async () => expect((await card(d)).resolutionNote).toBe('declined_in_t3'), { timeout: 5000 });
  });

  it('learns it also when it ended while nobody listened and the thread waits for something else by now', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    await shown(d);
    t3.state.leavesOut = true;
    t3.wantsNoMore('build', 'saved', { quietly: true });
    t3.hold({ ...t3.rows.get('build')!, pendingRuntimeRequest: { id: 'approval-1', kind: 'command', createdAt: at(20) } }, undefined,
      [{ id: 'approval-1', kind: 'command', status: 'pending', createdAt: at(20) }]);
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'build/turn-item:asked:build': 'saved_in_t3', 'build/approval-1': 'open' }), { timeout: 8000 });
  });

  it('learns it also when the agent is done by the time the connection is back', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    await shown(d);
    t3.wantsNoMore('build', 'saved', { quietly: true });
    // T3 sends nothing by itself of a thread that is not at work, and a read of it has no entries.
    t3.hold({ ...t3.rows.get('build')!, status: 'completed', activeRunId: null });
    t3.drop();
    await vi.waitFor(async () => expect((await card(d)).resolutionNote).toBe('saved_in_t3'), { timeout: 8000 });
  }, 20_000);

  it('stays open after a restart while T3 names something else that the thread waits for', async () => {
    const [t3, dbPath] = [await anotherMachine(), database()];
    wants(t3, { type: 'link_request', reason: 'The tests need it.', hint: 'build server' });
    const before = await dusk(t3, dbPath);
    await shown(before);
    await before.close();
    t3.state.leavesOut = true;
    t3.hold({ ...t3.rows.get('build')!, pendingRuntimeRequest: { id: 'approval-1', kind: 'command', createdAt: at(20) } }, undefined,
      [{ id: 'approval-1', kind: 'command', status: 'pending', createdAt: at(20) }]);
    const d = await dusk(null, dbPath);
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'build/approval-1': 'open' }), { timeout: 8000 });
    await later();
    expect(d.asks()).toMatchObject({ 'build/turn-item:asked:build': 'open' });
  }, 20_000);

  it('names its thread without a link or a code', async () => {
    const t3 = await anotherMachine();
    t3.wants(listed('build', `Sign in at ${PAGE} with ${CODE}`), SIGN_IN);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(alerts()).toHaveLength(1), { timeout: 5000 });
    expect(alerts()[0]).toContain('Sign in at [sign-in link] with [code redacted]');
    for (const text of PRIVATE) expect(alerts()[0]).not.toContain(text);
    expect(d.store.listCards('open')[0].title).toBe('Sign in at [sign-in link] with [code redacted]: Sign-in: Northwind packages');
  });

  it('keeps its line while its machine is away after a restart, and has the words again with it', async () => {
    const [t3, dbPath] = [await anotherMachine(), database()];
    wants(t3);
    const before = await dusk(t3, dbPath);
    const { id } = await shown(before);
    await before.close();
    t3.state.away = true;
    const d = await dusk(null, dbPath);
    const found = await card(d);
    expect(found).toMatchObject({ id, status: 'open', summary: 'Sign-in: Northwind packages' });
    expect(signInOf(found)).toEqual({ id: 'turn-item:asked:build', kind: 'secret', label: 'Northwind packages' });
    t3.state.away = false;
    expect((await vi.waitFor(async () => {
      const now = await card(d);
      expect(signInOf(now)?.words).toBeTruthy();
      return now;
    }, { timeout: 15_000 })).id).toBe(id);
    expect(d.alerts).toEqual([]);
  }, 20_000);

  it('shows which machine T3 asks to connect', async () => {
    const t3 = await anotherMachine();
    const { id } = wants(t3, { type: 'link_request', reason: 'The tests need the *build server*.', url: 'https://builds.example.com', hint: 'build server' });
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found).toMatchObject({ kind: 'auth_grant', title: 'Build: Connect a machine: build server' });
    expect(signInOf(found)).toEqual({ id, kind: 'machine', label: 'build server', words: {
      reason: 'The tests need the *build server*.', url: 'https://builds.example.com/', code: null, fields: [], isWhole: true } });
    t3.live('build', 'turn-item.updated', { ...t3.wants(t3.rows.get('build')! as never, { type: 'link_request', reason: 'Tests.', hint: 'build server',
      requestedAccess: 'full-access' }) });
    // The access that the agent asks for shows in T3 alone.
    await vi.waitFor(async () => expect(signInOf(await card(d))?.words).toMatchObject({ reason: 'Tests.', isWhole: false }), { timeout: 5000 });
    t3.wantsNoMore('build', 'failed');
    expect(await closed(d)).toMatchObject({ note: 'not_connected_in_t3' });
  });

  it('takes no message for an answer', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    const { id } = await shown(d);
    const sent = await d.call('POST', `/cards/${encodeURIComponent(id)}/reply`, { message: 'Done', clientRequestId: 'request-1', expectedAskMessageId: null });
    expect(sent.status).toBe(409);
    expect([t3.state.answers, t3.state.responds]).toEqual([[], []]);
    expect((await card(d)).status).toBe('open');
  });
});

describe('The code of a sign-in', () => {
  it.each([
    ['Enter the code: ABCD-1234-EFGH', 'ABCD-1234-EFGH'],
    ['For PROJ-1234, open the page. The code is 482913.', '482913'],
    ['Then enter the code:\n\nQCFK-NWBX', 'QCFK-NWBX'],
    ['Enter ABCD-1234-EFGH there', 'ABCD-1234-EFGH'],
    ['Enter ABCD-1234-EFGHI there', null],
    ['Open the page of PROJ-1234', null],
    ['Open the page: QC4K-N7BX', 'QC4K-N7BX'],
    ['Use a READ-ONLY key', null],
    ['Use the account of PROJ-1234. The code is 482913.', '482913'],
    ['Passcode: 482913', '482913'],
    [`Enter ${'x '.repeat(27)}ABCD-1234-EFGH`, 'ABCD-1234-EFGH'],
  ])('is whole, or is none: %s', (text, code) => {
    expect(codeIn(text)).toBe(code);
  });

  it('is looked for without an end to it, whatever an agent writes', () => {
    const began = performance.now();
    for (const text of [`The code${' '.repeat(50_000)}`, 'code ('.repeat(10_000), '1234-'.repeat(10_000)]) expect(codeIn(text)).toBeNull();
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it('is not in a label, also when the words name another one', () => {
    expect(withoutCodes('Northwind, code 482913', 'ABCD-1234')).toBe('Northwind, code [code redacted]');
    expect(withoutCodes('Northwind ABCD-1234-EFGH')).toBe('Northwind [code redacted]');
    expect(withoutCodes('Northwind, enter abcd-1234-efgh')).toBe('Northwind,[code redacted]');
    expect(withoutCodes('Northwind ABCD-1234-EFG')).toBe('Northwind [code redacted]');
    expect(withoutCodes('Northwind PIN 482913')).toBe('Northwind PIN [code redacted]');
    expect(withoutCodes('Northwind, PASSCODE: 482913')).toBe('Northwind, PASSCODE: [code redacted]');
    expect(withoutCodes('Northwind at signin.example.com/device?flow=k3v9q2')).toBe('Northwind at [sign-in link]');
    expect(withoutCodes('Northwind at example.com/packages')).toBe('Northwind at example.com/packages');
    expect(withoutCodes('A READ-ONLY key')).toBe('A READ-ONLY key');
  });
});

describe('A sign-in on this computer', () => {
  /** This computer with T3's history reader, and with a link to its own T3 or without. */
  async function here(entry: object = SIGN_IN, linked = false) {
    const [t3, history, dbPath] = [await anotherMachine(), ownHistory(), database()];
    const wanted = wants(t3, entry);
    history.hold(t3.rows.get('build')!, t3.messages.get('build')!);
    history.wants('build', wanted);
    if (linked) pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await d.sync.syncNow(false);
    return { t3, history, wanted, d };
  }

  it('shows the same without a link, from the history reader', async () => {
    const { wanted, d } = await here({ ...SIGN_IN, fields: FIELDS });
    const found = await card(d);
    expect(found).toMatchObject({ kind: 'auth_grant', priority: 'urgent', status: 'open', title: 'Build: Sign-in: Northwind packages',
      summary: 'Sign-in: Northwind packages' });
    expect(signInOf(found)).toMatchObject({ id: wanted.id, kind: 'secret', label: 'Northwind packages',
      words: { reason: REASON, url: PAGE, code: CODE, isWhole: true, fields: [{ name: 'user' }, { name: 'password' }, { name: 'team' }] } });
    for (const text of PRIVATE) expect(stored(d)).not.toContain(text);
  });

  it('says that T3 has more when it cannot read the fields', async () => {
    const { d } = await here({ ...SIGN_IN, fields: 'user and password' });
    expect(signInOf(await card(d))?.words).toMatchObject({ reason: REASON, fields: [], isWhole: false });
  });

  it('is read whatever T3 calls it', async () => {
    const { d } = await here({ ...SIGN_IN, id: 'item one #1' });
    expect(signInOf(await card(d))).toMatchObject({ id: 'item one #1', words: { url: PAGE } });
  });

  it.each([['saved', 'saved_in_t3'], ['declined', 'declined_in_t3'], ['cancelled', 't3_request_withdrawn']] as const)(
    'closes once it was %s, and says so', async (how, note) => {
      const { t3, history, d } = await here();
      t3.wantsNoMore('build', how, { quietly: true });
      history.change(`UPDATE orchestration_v2_projection_turn_items SET status = '${how === 'saved' ? 'completed' : 'cancelled'}',
        payload_json = json_set(payload_json, '$.secretStatus', '${how}')`);
      await d.sync.syncNow(false);
      expect(await closed(d)).toMatchObject({ note, signIn: { label: 'Northwind packages' } });
    });

  it('says that a link which the reader hides is missing, and has it from the link', async () => {
    const hidden = { ...SIGN_IN, reason: 'Sign in there.', url: 'https://signin.example.com/authorize?state=[masked:high-entropy]' };
    const { d } = await here(hidden);
    expect(signInOf(await card(d))?.words).toMatchObject({ url: null, isWhole: false });
    const both = await here(hidden, true);
    // The link has the words as T3 has them, and the card stays the one of the reader.
    Object.assign(both.wanted, { url: PAGE });
    both.t3.send(both.t3.updated(both.t3.rows.get('build')!));
    both.t3.live('build', 'turn-item.updated', both.wanted);
    await vi.waitFor(async () => expect(signInOf(await card(both.d))?.words).toMatchObject({ url: PAGE, isWhole: true }), { timeout: 5000 });
    expect((await both.d.board()).Build.metadata.environment).toBeUndefined();
    expect(Object.values(await both.d.board())).toHaveLength(1);
  });
});
