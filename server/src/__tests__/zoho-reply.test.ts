import { describe, expect, it } from 'vitest';
import { bench, connected, expectNoSecrets, item, look, MINUTE, wait, waits, zoho } from './fakes/zoho-bench.js';
import { ARCHIVE, RIGHTS, type FakeMail } from './fakes/zoho.js';
import { connect, start } from './fakes/zoho-bench.js';

const undoMs = 20;
const send = async (mail: FakeMail, body = 'Thursday <3 & Friday.\nSee you.') => {
  const { recipient, subject } = item(mail).linkedReply!;
  const content = { commsId: item(mail).id, recipient, subject, body };
  const post = (path: string, payload: Record<string, unknown>) => bench.app.inject({ method: 'POST', url: `/api/connectors/zoho-mail/${path}`, payload });
  const confirmed = await post('send/confirm-token', content);
  const res = await post('send', { ...content, humanConfirmed: true, initiator: 'human', confirmationToken: confirmed.json().confirmationToken, replyId: crypto.randomUUID() });
  return { status: res.statusCode, ...(res.json() as { error?: string }) };
};
const outgoing = (mail: FakeMail) => item(mail).linkedReply?.outgoing;
const until = async (mail: FakeMail, state: string) => expect(await bench.until(() => outgoing(mail)?.state === state), JSON.stringify(outgoing(mail))).toBe(true);
const ready = async (over: Partial<FakeMail> = {}) => {
  await connected({ linkedAccounts: { undoMs } });
  const mail = zoho.mail(over);
  await look();
  wait(MINUTE);
  return mail;
};

describe('A reply from a Zoho mailbox', () => {
  it('goes to the sender alone, once, and the conversation leaves at once and stays away', async () => {
    const mail = await ready({ cc: 'someone@studio.example' });
    expect(await send(mail)).toMatchObject({ status: 200 });
    await until(mail, 'sent');
    expect(zoho.replies).toEqual([{
      path: `/api/accounts/7000000001/messages/${mail.id}`, action: 'reply', fromAddress: 'kim@northwind.example', toAddress: 'dana@studio.example',
      subject: `Re: ${mail.subject}`, content: '<div style="white-space:pre-wrap">Thursday &lt;3 &amp; Friday.<br>See you.</div>', mailFormat: 'html', askReceipt: 'no',
    }]);
    expect(waits()).toEqual([]);
    await look();
    await look();
    expect(waits()).toEqual([]);
    expect(item(mail)).toMatchObject({ state: 'archived', linkedReply: { answer: { text: 'Thursday <3 & Friday.\nSee you.' } } });
    await expectNoSecrets();
  });

  it('goes to the address that the mail names for answers, and comes from the one it went to', async () => {
    const mail = await ready({ headers: { 'Reply-To': ['"The team" <team@studio.example>'] }, to: 'studio@northwind.example' });
    await send(mail);
    await until(mail, 'sent');
    expect(zoho.replies).toMatchObject([{ toAddress: 'team@studio.example', fromAddress: 'studio@northwind.example' }]);
  });

  it.each([
    ['"old@studio.example" <desk@studio.example>', 'desk@studio.example'],
    ['"Reyes, Dana <old@studio.example>" <desk@studio.example>', 'desk@studio.example'],
    ['"desk@studio.example" <hello@northwind.example>', 'dana@studio.example'],
    ['kim@northwind.example, The team <desk@studio.example>', 'desk@studio.example'],
    ['"desk@studio.example', 'dana@studio.example'],
    ['"desk@studio.example\\', 'dana@studio.example'],
    ['"The \\" <old@studio.example>, team" <desk@studio.example>', 'desk@studio.example'],
    ['<old@studio.example, desk@studio.example>', 'dana@studio.example'],
    ['Write to old@studio.example please', 'dana@studio.example'],
  ])('takes no address out of a name: %s', async (field, to) => {
    const mail = await ready({ headers: { 'Reply-To': [field] } });
    await send(mail);
    await until(mail, 'sent');
    expect(zoho.replies).toMatchObject([{ toAddress: to }]);
  });

  it.each(["o'brien@studio.example", "'lee@studio.example"])('goes to %s as it is', async (from) => {
    const mail = await ready({ from });
    await send(mail);
    await until(mail, 'sent');
    expect(zoho.replies).toMatchObject([{ toAddress: from }]);
  });

  it('does not go out when the answer in Zoho is no longer among the newest that were sent', async () => {
    const mail = await ready();
    zoho.answer(mail);
    for (let index = 0; index < 35; index++) {
      wait(1_000);
      zoho.mail({ folder: '9000000002005', from: 'kim@northwind.example', subject: `Sent ${index}`, unread: false });
    }
    await send(mail);
    await until(mail, 'back');
    expect(outgoing(mail)?.why).toMatch(/You wrote in this conversation after this mail/);
    expect(zoho.replies).toEqual([]);
  });

  it('comes from the main address when Zoho does not send from the other one', async () => {
    const mail = await ready({ to: 'hello@northwind.example' });
    await send(mail);
    await until(mail, 'sent');
    expect(zoho.replies).toMatchObject([{ fromAddress: 'kim@northwind.example' }]);
  });

  it.each([
    ['an answer with a fault in it', { body: { status: { code: 400, description: 'Invalid Input' }, data: { errorCode: 'INVALID_FROM' } } }, 'back', /did not take this reply/],
    ['a request to wait', { status: 429, body: '' }, 'back', /asks to wait/],
    ['a fault of its own', { status: 502, body: '' }, 'unsure', undefined],
    ['a fault with a token in its name', { status: 500, body: { status: { code: 500 }, data: { errorCode: 'TOKEN_SERVICE_UNAVAILABLE' } } }, 'unsure', undefined],
    ['the end of the session', { status: 401, body: { status: { code: 401 }, data: { errorCode: 'INVALID_OAUTHTOKEN' } } }, 'back', /Send it again.*Nothing went out/],
    ['a good code with a failure', { body: { status: { code: 200, description: 'failure' } } }, 'unsure', undefined],
    ['a success with an error in it', { body: { status: { code: 200, description: 'success' }, data: { error: 'Send failed' } } }, 'unsure', undefined],
    ['an answer that says nothing', { status: 200, body: {} }, 'unsure', undefined],
    ['an answer that is no JSON', { status: 200, body: '<html>' }, 'unsure', undefined],
  ])('is not sent after %s', async (_name, answer, state, why) => {
    const mail = await ready();
    let asked = 0;
    zoho.instead = ({ method, host }) => (method === 'POST' && host.startsWith('mail.') ? (asked++, answer) : undefined);
    await send(mail);
    await until(mail, state);
    if (why) expect(outgoing(mail)?.why).toMatch(why);
    expect(outgoing(mail)?.text).toBe('Thursday <3 & Friday.\nSee you.');
    await look();
    await look();
    expect(asked).toBe(1);
  });

  it('is unsure when the connection breaks after Zoho took it, and leaves once the sent mail shows', async () => {
    const mail = await ready();
    zoho.instead = ({ method, host }) => {
      if (method !== 'POST' || !host.startsWith('mail.')) return undefined;
      zoho.answer(mail);
      return { breaks: true };
    };
    await send(mail);
    await until(mail, 'unsure');
    expect(zoho.replies).toHaveLength(1);
    await look();
    expect(waits()).toEqual([]);
    expect(zoho.replies).toHaveLength(1);
  });

  it('says which right is missing, and raises no alert', async () => {
    await start({ linkedAccounts: { undoMs } });
    await connect(zoho.form(RIGHTS.slice(0, 3)));
    await bench.sync.accountChanged('zoho-mail');
    const mail = zoho.mail();
    await look();
    await send(mail);
    await until(mail, 'back');
    expect(outgoing(mail)?.why).toMatch(/without the right ZohoMail\.messages\.CREATE.*Nothing went out/);
    expect(bench.openCards().filter((title) => /sign/i.test(title))).toEqual([]);
  });

  it('does not go out when the person answered in Zoho while it waited', async () => {
    const mail = await ready();
    await send(mail);
    zoho.answer(mail);
    await until(mail, 'back');
    expect(outgoing(mail)?.why).toMatch(/You wrote in this conversation after this mail/);
    expect(zoho.replies).toEqual([]);
  });

  it.each([
    ['answered in Zoho and is no longer among the newest', false, /You wrote in this conversation after this mail/],
    ['moved out of the Inbox', true, /not among the newest 400 in your Inbox/],
  ])('does not go out when the mail was %s', async (_name, isMoved, why) => {
    const mail = await ready();
    if (isMoved) mail.folder = ARCHIVE;
    else zoho.answer(mail);
    for (let index = 0; index < 205; index++) zoho.mail({ subject: `Later ${index}`, at: Date.now() + index + 1 });
    wait(MINUTE);
    await send(mail);
    await until(mail, 'back');
    expect(outgoing(mail)?.why).toMatch(why);
    expect(outgoing(mail)?.text).toBe('Thursday <3 & Friday.\nSee you.');
    expect(zoho.replies).toEqual([]);
  });

  it.each([
    ['from another address, into the Inbox', { folder: '9000000002001', from: 'hello@northwind.example' }],
    ['and it was archived', { folder: ARCHIVE }],
  ])('does not go out after an answer in Zoho %s', async (_name, over) => {
    const mail = await ready();
    await send(mail);
    zoho.answer(mail, over);
    await until(mail, 'back');
    expect(zoho.replies).toEqual([]);
  });

  it('does not go out when Zoho sends the mail in a form that cannot be read', async () => {
    const mail = await ready();
    await send(mail);
    mail.odd = { receivedTime: null };
    await until(mail, 'back');
    expect(zoho.replies).toEqual([]);
  });

  it.each([
    ['gives no mails of a conversation', () => { zoho.knowsTalks = false; }],
    ['refuses to list a conversation', () => { zoho.instead = ({ query }) => (query.has('threadId') ? { status: 400, body: { status: { code: 400 } } } : undefined); }],
  ])('looks at what was sent when Zoho %s', async (_name, change) => {
    const mail = await ready();
    const other = zoho.mail({ thread: '844' });
    await look();
    change();
    zoho.answer(mail);
    await send(mail);
    await until(mail, 'back');
    await send(other);
    await until(other, 'sent');
    expect(zoho.replies).toHaveLength(1);
  });

  it('needs four requests at most to know that it may go out', async () => {
    const mail = await ready({ thread: '844' });
    zoho.knowsTalks = false;
    for (let index = 0; index < 205; index++) zoho.mail({ at: Date.now() + index + 1 });
    const before = zoho.requests.length;
    await send(mail);
    await until(mail, 'sent');
    expect(zoho.requests.slice(before).map(({ method }) => method)).toEqual(['GET', 'GET', 'GET', 'GET', 'POST']);
  });

  it('goes out to a mail that is no longer among the newest', async () => {
    const mail = await ready();
    for (let index = 0; index < 35; index++) {
      wait(1_000);
      zoho.mail({ subject: `Later ${index}` });
    }
    await send(mail);
    await until(mail, 'sent');
    expect(zoho.replies).toHaveLength(1);
  });

  it('can be taken back, and then nothing goes out', async () => {
    await connected({ linkedAccounts: { undoMs: 60_000 } });
    const mail = zoho.mail();
    await look();
    await send(mail);
    const { id } = outgoing(mail)!;
    const res = await bench.app.inject({ method: 'POST', url: '/api/connectors/zoho-mail/send/undo', payload: { commsId: item(mail).id, replyId: id } });
    expect(res.json()).toMatchObject({ fate: 'undone' });
    expect(zoho.replies).toEqual([]);
    expect(waits()).toHaveLength(1);
  });

  it('leaves a mail that came just before it waiting, and says that this one is for Zoho', async () => {
    const mail = await ready({ thread: '833' });
    const next = zoho.mail({ subject: 'One more thing', thread: '833' });
    wait(1_000);
    await send(mail);
    await until(mail, 'sent');
    await look();
    expect(waits()).toEqual(['One more thing']);
    await send(next, 'And that too.');
    await until(next, 'back');
    expect(outgoing(next)).toMatchObject({ text: 'And that too.', why: expect.stringMatching(/You wrote in this conversation after this mail.*Zoho/) });
    expect(zoho.replies).toHaveLength(1);
  });

  it('answers one mail alone, so a new question that is answered in Zoho right after it goes too', async () => {
    const mail = await ready();
    await send(mail);
    await until(mail, 'sent');
    wait(20_000);
    const next = zoho.mail({ subject: 'And the room?', thread: mail.thread });
    wait(40_000);
    zoho.answer(next);
    await look();
    await look();
    expect(waits()).toEqual([]);
  });

  it('counts as one sent mail, also when Zoho takes ten seconds to say so and the person writes there meanwhile', async () => {
    const mail = await ready({ thread: '833' });
    zoho.instead = ({ method, host }) => {
      if (method !== 'POST' || !host.startsWith('mail.')) return undefined;
      zoho.answer(mail);
      wait(3_000);
      const next = zoho.mail({ subject: 'And the room?', thread: '833' });
      wait(6_000);
      zoho.answer(next);
      wait(1_000);
      return { body: { status: { code: 200, description: 'success' }, data: {} } };
    };
    await send(mail);
    await until(mail, 'sent');
    await look();
    await look();
    expect(waits()).toEqual([]);
  });

  it('leaves a third mail waiting that came just before the second of two replies, with the clock of Zoho ahead', async () => {
    const AHEAD = 5_000;
    const first = await ready({ thread: '833' });
    const reply = async (mail: FakeMail) => {
      await send(mail);
      await until(mail, 'sent');
      zoho.mails.at(-1)!.at += AHEAD;
    };
    await reply(first);
    wait(1_000);
    const second = zoho.mail({ subject: 'Second', thread: '833', at: Date.now() + AHEAD });
    await look(6_000);
    zoho.mail({ subject: 'Third', thread: '833', at: Date.now() + AHEAD });
    wait(1_000);
    // The first reply is now nearer to this one than its own sent mail.
    await reply(second);
    await look();
    await look();
    expect(waits()).toEqual(['Third']);
  });

  it('goes out to a new question that came after an answer', async () => {
    const mail = await ready();
    zoho.answer(mail);
    wait(10_000);
    const next = zoho.mail({ subject: 'A further question', thread: mail.thread });
    await look();
    await send(next);
    await until(next, 'sent');
    expect(zoho.replies).toHaveLength(1);
  });

  it('goes where the headers want it when they can be read alone', async () => {
    zoho.marks = true;
    await connected({ linkedAccounts: { undoMs } });
    zoho.mail({ subject: 'The try with a text' });
    await look();
    const mail = zoho.mail({ headers: { 'Reply-To': ['desk@studio.example'] } });
    await look();
    expect(item(mail).linkedReply).toMatchObject({ firstLines: true, recipient: 'desk@studio.example' });
    expect(mail.unread).toBe(true);
  });

  it('asks a mail that shows only its first lines where it wants its answer', async () => {
    zoho.marks = true;
    zoho.marksByHeaders = true;
    await connected({ linkedAccounts: { undoMs } });
    zoho.mail({ subject: 'The try with a text' });
    zoho.mail({ subject: 'The try with headers', thread: '902' });
    await look();
    const mail = zoho.mail({ headers: { 'Reply-To': ['desk@studio.example'] } });
    await look();
    expect(item(mail).linkedReply).toMatchObject({ firstLines: true, recipient: 'dana@studio.example' });
    await send(mail);
    await until(mail, 'back');
    expect(outgoing(mail)?.why).toMatch(/wants its answer at desk@studio\.example/);
    expect(zoho.replies).toEqual([]);
  });
});
