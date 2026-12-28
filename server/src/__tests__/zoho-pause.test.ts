import { describe, expect, it, vi } from 'vitest';
import { bench, connect, connected, HOUR, item, look, MINUTE, row, wait, waits, zoho } from './fakes/zoho-bench.js';
import { SENT } from './fakes/zoho.js';
import { never } from './fixtures/chats.js';

const tooMany = { status: 429, headers: { 'retry-after': '600' } };
const reading = () => bench.sync.linkedAccounts!.reading('zoho-mail');
/** What a look does: one question to the mailbox. */
const ask = () => reading()!.ask('folders', never);
/** Connecting lists the Inbox too, and only what fills Comms goes on to the sent mail. */
const readsInbox = () => zoho.requests.some(({ query }) => query.get('folderId') === SENT);

async function paused(who: 'look' | 'Inbox') {
  await connected({ linkedAccounts: { undoMs: 20 } });
  const mail = zoho.mail({ subject: 'Waits here' });
  await look();
  zoho.instead = () => tooMany;
  if (who === 'look') expect(await ask()).toMatchObject({ status: 429, retryAfterMs: 600_000 });
  else await look();
  zoho.instead = undefined;
  zoho.requests.length = 0;
  return mail;
}

describe('A mailbox that wants to be left alone', () => {
  it.each(['look', 'Inbox'] as const)('is asked by neither the look nor the Inbox, though only the %s heard it', async (who) => {
    await paused(who);
    await look(2 * MINUTE);
    expect(await ask()).toMatchObject({ status: 429, retryAfterMs: 480_000 });
    expect(zoho.requests).toHaveLength(0);
    // What waits stays, and nothing alerts.
    expect([waits(), bench.pushed.filter((title) => title.includes('Zoho'))]).toEqual([['Waits here'], []]);
    expect((await row()).status).toBe('connected');
    await look(10 * MINUTE);
    expect(readsInbox()).toBe(true);
    expect(await ask()).toMatchObject({ status: 200 });
    expect((await row()).intake).toMatchObject({ state: 'read' });
  });

  it('is asked nothing more by a reading of the Inbox that is under way', async () => {
    await connected();
    zoho.requests.length = 0;
    zoho.instead = async ({ path }) => {
      if (path.endsWith('/folders')) return tooMany;
      // The look hears it while the Inbox waits for its first list.
      if (path.endsWith('/messages/view')) await ask();
      return undefined;
    };
    await look();
    expect(zoho.requests.map(({ path }) => path.split('/').at(-1))).toEqual(['view', 'folders']);
    expect(readsInbox()).toBe(false);
  });

  it('is left alone for the longest pause that it asked for', async () => {
    await connected();
    // Both questions are out before the first answer comes.
    let [count, open] = [0, () => {}];
    const both = new Promise<void>((resolve) => { open = resolve; });
    zoho.instead = async () => {
      const isFirst = ++count === 1;
      if (count === 2) open();
      await both;
      if (!isFirst) await new Promise((resolve) => { setTimeout(resolve, 20); });
      return isFirst ? tooMany : { status: 429 };
    };
    await Promise.all([ask(), ask()]);
    zoho.instead = undefined;
    wait(2 * MINUTE);
    expect(await ask()).toMatchObject({ status: 429, retryAfterMs: 480_000 });
  });

  it.each(['look', 'Inbox'] as const)('is read again when the clock was set back after a pause that the %s heard', async (who) => {
    await paused(who);
    wait(-3 * HOUR);
    for (let n = 0; n < 5; n++) await look();
    expect(readsInbox()).toBe(true);
    expect(await ask()).toMatchObject({ status: 200 });
  });

  it('keeps its pause when an answer for the sign-in before it comes late', async () => {
    await connected();
    let [answer, isOut] = [() => {}, () => {}];
    const [late, out] = [new Promise<void>((resolve) => { answer = resolve; }), new Promise<void>((resolve) => { isOut = resolve; })];
    zoho.instead = async () => {
      isOut();
      await late;
      return { status: 429 };
    };
    const before = ask().catch(() => null);
    await out;
    zoho.instead = undefined;
    await connect();
    zoho.instead = () => tooMany;
    await ask();
    answer();
    await before;
    expect(await ask()).toMatchObject({ status: 429, retryAfterMs: 600_000 });
  });

  it('is asked when the person wants it read now, and after a new sign-in', async () => {
    await paused('look');
    await bench.sync.checkAgain('linked:zoho-mail');
    expect(readsInbox()).toBe(true);
    zoho.instead = () => tooMany;
    await ask();
    zoho.instead = undefined;
    zoho.requests.length = 0;
    expect(await connect()).toMatchObject({ status: 200 });
    await bench.sync.accountChanged('zoho-mail');
    expect(readsInbox()).toBe(true);
    expect(await ask()).toMatchObject({ status: 200 });
  });

  it('still sends the reply of the person, once', async () => {
    const mail = await paused('look');
    const { recipient, subject } = item(mail).linkedReply!;
    const content = { commsId: item(mail).id, recipient, subject, body: 'Thursday.' };
    const post = (path: string, payload: object) => bench.app.inject({ method: 'POST', url: `/api/connectors/zoho-mail/${path}`, payload });
    const { confirmationToken } = (await post('send/confirm-token', content)).json() as { confirmationToken: string };
    expect((await post('send', { ...content, humanConfirmed: true, initiator: 'human', confirmationToken, replyId: crypto.randomUUID() })).statusCode).toBe(200);
    expect(await bench.until(() => item(mail).linkedReply?.outgoing?.state === 'sent')).toBe(true);
    expect(zoho.replies).toHaveLength(1);
  });
});

describe('The session of a mailbox', () => {
  it('is renewed once for a look and the Inbox', async () => {
    await connected();
    wait(2 * HOUR);
    zoho.requests.length = 0;
    await Promise.all([ask(), ask(), bench.tick()]);
    expect(zoho.requests.filter(({ form }) => form.get('grant_type') === 'refresh_token')).toHaveLength(1);
  });

  it('asks for a new sign-in when Zoho ended it, and not when only a right is missing', async () => {
    await connected();
    zoho.instead = ({ path }) => (path.endsWith('/folders') ? { body: { status: { code: 403 }, data: { errorCode: 'INVALID_OAUTHSCOPE' } } } : undefined);
    const forbidden = await ask();
    expect([forbidden.status, reading()!.isRefused(forbidden)]).toEqual([403, false]);
    zoho.instead = undefined;
    zoho.sessions.clear();
    zoho.tokens.clear();
    const account = reading()!;
    const report = vi.spyOn(bench.sync.linkedAccounts!, 'reportRefused');
    expect(account.isRefused(await ask())).toBe(true);
    expect(report).toHaveBeenCalledTimes(1);
    expect((await row()).status).toBe('expired');
    expect(reading()).toBeNull();
  });
});
