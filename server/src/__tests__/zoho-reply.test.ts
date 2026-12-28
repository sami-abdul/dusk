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

  it('goes to an address with an apostrophe in it as it is', async () => {
    const mail = await ready({ from: "o'brien@studio.example", sender: "Pat O'Brien" });
    await send(mail);
    await until(mail, 'sent');
    expect(zoho.replies).toMatchObject([{ toAddress: "o'brien@studio.example" }]);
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
    expect(outgoing(mail)?.why).toMatch(/answered or closed in Email meanwhile/);
    expect(zoho.replies).toEqual([]);
  });

  it('does not go out when the list of sent mail changed while it was read', async () => {
    const mail = await ready();
    zoho.answer(mail);
    const others = Array.from({ length: 35 }, (_, index) => {
      wait(1_000);
      return zoho.mail({ folder: '9000000002005', from: 'kim@northwind.example', subject: `Sent ${index}`, unread: false });
    });
    // The last mail of the first page is deleted before the next page is asked for.
    zoho.instead = ({ query }) => {
      if (query.get('folderId') === '9000000002005' && query.get('start') !== '1') zoho.mails = zoho.mails.filter((one) => one !== others[5]);
      return undefined;
    };
    await send(mail);
    await until(mail, 'back');
    expect(outgoing(mail)?.why).toMatch(/changed while it was read.*Nothing went out/);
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
    expect(outgoing(mail)?.why).toMatch(/answered or closed in Email meanwhile/);
    expect(zoho.replies).toEqual([]);
  });

  it.each([
    ['answered in Zoho and is no longer among the newest', false],
    ['answered in Zoho and moved out of the Inbox', true],
  ])('does not go out when the mail was %s', async (_name, isMoved) => {
    const mail = await ready();
    zoho.answer(mail);
    if (isMoved) mail.folder = ARCHIVE;
    for (let index = 0; index < 35; index++) {
      wait(1_000);
      zoho.mail({ subject: `Later ${index}` });
    }
    await send(mail);
    await until(mail, 'back');
    expect(outgoing(mail)?.why).toMatch(/answered or closed in Email meanwhile/);
    expect(zoho.replies).toEqual([]);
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

  it('leaves a mail that came just before it waiting, and that one can be answered next', async () => {
    const mail = await ready({ thread: '833' });
    const next = zoho.mail({ subject: 'One more thing', thread: '833' });
    wait(1_000);
    await send(mail);
    await until(mail, 'sent');
    await look();
    expect(waits()).toEqual(['One more thing']);
    await send(next, 'And that too.');
    await until(next, 'sent');
    await look();
    expect(waits()).toEqual([]);
    expect(zoho.replies).toHaveLength(2);
  });

  it('asks a mail that shows only its first lines where it wants its answer', async () => {
    zoho.marks = true;
    await connected({ linkedAccounts: { undoMs } });
    zoho.mail({ subject: 'The one try' });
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
