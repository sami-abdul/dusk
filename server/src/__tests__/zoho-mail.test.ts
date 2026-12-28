import { describe, expect, it } from 'vitest';
import { bench, connect, connected, HOUR, item, look, MINUTE, row, wait, waits, zoho } from './fakes/zoho-bench.js';
import { ARCHIVE, type FakeMail, type ZohoRequest } from './fakes/zoho.js';

const isList = ({ path }: ZohoRequest) => path.endsWith('/messages/view');
const isSent = (request: ZohoRequest) => isList(request) && request.query.get('folderId') === '9000000002005';
const isInbox = (request: ZohoRequest) => isList(request) && request.query.get('folderId') === '9000000002001';
const isLong = ({ query }: ZohoRequest) => Number(query.get('limit')) > 30;
const textsOf = (mail: FakeMail) => zoho.requests.filter(({ path }) => path.endsWith(`/messages/${mail.id}/content`)).length;

describe('What waits in a Zoho mailbox', () => {
  it('brings in the unread mail that is there, and none that was opened before', async () => {
    zoho.mail({ subject: 'Unread', at: Date.now() - 2 * HOUR });
    zoho.mail({ subject: 'Opened', at: Date.now() - HOUR, unread: false });
    zoho.mail({ subject: 'Newest and opened', at: Date.now() - MINUTE, unread: false });
    await connected();
    expect(waits()).toEqual(['Unread']);
    expect((await row()).intake).toMatchObject({ state: 'read', line: '1 email waits on your reply' });
  });

  it('takes only the newest 30 of a full Inbox', async () => {
    for (let index = 0; index < 40; index++) zoho.mail({ subject: `Mail ${index}`, at: Date.now() - (index + 1) * MINUTE });
    await connected();
    await look();
    await look();
    expect(waits()).toHaveLength(30);
    expect(waits()).not.toContain('Mail 30');
  });

  it('counts what came later, opened or not, until it is answered', async () => {
    await connected();
    zoho.mail({ subject: 'Opened on the phone', unread: false });
    const mail = zoho.mail({ subject: 'Not opened' });
    await look();
    expect(waits().sort()).toEqual(['Not opened', 'Opened on the phone']);
    expect(item(mail)).toMatchObject({
      channel: 'Email', contact: 'Dana Reyes', fullText: 'Could you confirm the date of the review?',
      linkedReply: { connectorId: 'zoho-mail', recipient: 'dana@studio.example', from: 'kim@northwind.example', subject: 'Re: Not opened' },
    });
    wait(MINUTE);
    zoho.answer(mail);
    await look();
    expect(waits()).toEqual(['Opened on the phone']);
    // They write again.
    zoho.mail({ subject: 'Re: Not opened', thread: mail.thread, text: 'And who will come?' });
    await look();
    expect(waits()).toEqual(['Re: Not opened', 'Opened on the phone']);
  });

  it('goes when it was answered from another address, though the thread got its ID only then', async () => {
    await connected();
    const mail = zoho.mail();
    await look();
    expect(item(mail).conversationKey).toBe(mail.id);
    wait(MINUTE);
    zoho.answer(mail, { from: 'hello@northwind.example', sender: 'Northwind' });
    expect(mail.thread).not.toBe(mail.id);
    await look();
    expect(waits()).toEqual([]);
  });

  it.each(['moved', 'deleted'])('goes at once when it was %s', async (how) => {
    await connected();
    const mail = zoho.mail();
    await look();
    expect(waits()).toHaveLength(1);
    if (how === 'moved') mail.folder = ARCHIVE;
    else zoho.mails.splice(zoho.mails.indexOf(mail), 1);
    await look();
    expect(waits()).toEqual([]);
    expect(bench.openCards()).toEqual([]);
  });

  it('shows the newest mail of a conversation, and none once that one left the Inbox', async () => {
    await connected();
    const first = zoho.mail({ subject: 'First', thread: '811' });
    await look();
    const second = zoho.mail({ subject: 'Second', thread: '811' });
    await look();
    expect(waits()).toEqual(['Second']);
    second.folder = ARCHIVE;
    await look();
    expect(waits()).toEqual([]);
    expect(item(first).state).toBe('waiting');
  });

  it('brings in all 45 mails that came while it was off, and drops none', async () => {
    await connected();
    const mails = Array.from({ length: 45 }, (_, index) => {
      wait(MINUTE);
      return zoho.mail({ subject: `Mail ${index}` });
    });
    for (let count = 0; count < 4; count++) await look();
    expect(waits()).toHaveLength(45);
    // One behind the first page goes when it is answered, and one when it left the Inbox.
    zoho.answer(mails[3]);
    await look();
    expect(waits()).toHaveLength(44);
    mails[5].folder = ARCHIVE;
    for (let count = 0; count < 11; count++) await look();
    expect(waits()).toHaveLength(43);
    expect(waits()).not.toContain('Mail 5');
    expect((await row()).intake).toMatchObject({ line: '43 emails wait on your reply' });
  });

  it('keeps the start of the same mailbox through a new sign-in', async () => {
    await connected();
    const seen = zoho.mail({ subject: 'Seen here' });
    await look();
    wait(MINUTE);
    zoho.mail({ subject: 'Opened while signed out', unread: false });
    await connect();
    await bench.sync.accountChanged('zoho-mail');
    expect(waits()).toEqual(['Opened while signed out', 'Seen here']);
    // Another mailbox begins anew, and what waited in the first one goes.
    zoho.accounts[0] = { ...zoho.accounts[0], accountId: '7000000002' };
    wait(MINUTE);
    zoho.instead = ({ path }) => (path.includes('/7000000002/folders') ? { body: { status: { code: 200 }, data: [
      { folderId: '5001', folderType: 'Inbox', path: '/Inbox' }, { folderId: '5005', folderType: 'Sent', path: '/Sent' },
    ] } } : path.includes('/7000000002/') ? { body: { status: { code: 200 }, data: [] } } : undefined);
    expect(await connect()).toMatchObject({ status: 200 });
    await bench.sync.accountChanged('zoho-mail');
    expect(waits()).toEqual([]);
    expect(item(seen).state).toBe('waiting');
  });

  it.each([
    ['the list of sent mail fails', isSent, () => ({ status: 503, body: '' })],
    ['the list of sent mail is empty and has an error beside it', isSent, () => ({ body: { status: { code: 200, description: 'success' }, error: 'TRY_LATER', data: [] } })],
    ['the longer list of the Inbox fails', (request: ZohoRequest) => isInbox(request) && isLong(request), () => ({ status: 503, body: '' })],
    ['the longer list misses its first mails', (request: ZohoRequest) => isInbox(request) && isLong(request), () => ({ body: { status: { code: 200 }, data: [] } })],
  ])('closes nothing while %s', async (_name, isIt, answer) => {
    await connected();
    const answered = zoho.mail({ subject: 'Answered' });
    const moved = zoho.mail({ subject: 'Moved' });
    await look();
    expect(waits()).toHaveLength(2);
    wait(MINUTE);
    zoho.answer(answered);
    moved.folder = ARCHIVE;
    let asked = 0;
    zoho.instead = (request) => {
      if (!isIt(request)) return undefined;
      asked++;
      return answer();
    };
    await look();
    expect(asked).toBeGreaterThan(0);
    expect(waits()).toHaveLength(2);
    zoho.instead = undefined;
    await look();
    expect(waits()).toEqual([]);
  });

  it('closes nothing while the longer list of sent mail fails', async () => {
    await connected();
    const answered = zoho.mail({ subject: 'Answered' });
    const moved = zoho.mail({ subject: 'Moved' });
    await look();
    wait(MINUTE);
    zoho.answer(answered);
    moved.folder = ARCHIVE;
    // So many more were sent since that the answer is not among the newest.
    for (let index = 0; index < 35; index++) {
      wait(1_000);
      zoho.mail({ folder: '9000000002005', from: 'kim@northwind.example', subject: `Sent ${index}`, unread: false });
    }
    zoho.instead = (request) => (isSent(request) && isLong(request) ? { status: 503, body: '' } : undefined);
    await look();
    expect(waits()).toHaveLength(2);
    zoho.instead = undefined;
    await look();
    expect(waits()).toEqual([]);
  });

  it('looks as far back again after the longer list of sent mail failed, also when a new mail came', async () => {
    await connected();
    const answered = zoho.mail({ subject: 'Answered' });
    await look();
    wait(MINUTE);
    zoho.answer(answered);
    for (let index = 0; index < 35; index++) {
      wait(1_000);
      zoho.mail({ folder: '9000000002005', from: 'kim@northwind.example', subject: `Sent ${index}`, unread: false });
    }
    zoho.mail({ subject: 'New', unread: false, from: 'news@studio.example', headers: { 'List-Unsubscribe': ['<https://studio.example>'] } });
    zoho.instead = (request) => (isSent(request) && isLong(request) ? { status: 503, body: '' } : undefined);
    await look();
    zoho.instead = undefined;
    await look();
    await look();
    expect(waits()).not.toContain('Answered');
  });

  it('keeps one row for a conversation whose first mail is far back when Zoho names it', async () => {
    await connected();
    const first = zoho.mail({ subject: 'Old' });
    await look();
    for (let index = 0; index < 33; index++) zoho.mail({ subject: `Other ${index}`, at: Date.now() + index + 1 });
    await look();
    await look();
    first.thread = '3333';
    zoho.mail({ subject: 'New', thread: '3333' });
    await look();
    expect(waits().filter((subject) => ['Old', 'New'].includes(subject))).toEqual(['New']);
  });

  it.each([
    ['Dusk starts anew', () => bench.restart()],
    ['a new sign-in', async () => { await connect(); }],
  ])('keeps away what was answered in Zoho long ago, also after %s, until something new comes there', async (_name, happens) => {
    await connected();
    const mail = zoho.mail({ subject: 'Answered' });
    await look();
    zoho.answer(mail);
    await look();
    for (let index = 0; index < 31; index++) {
      wait(1_000);
      zoho.mail({ folder: '9000000002005', from: 'kim@northwind.example', subject: `Sent ${index}`, unread: false });
    }
    zoho.mail({ subject: 'Newer' });
    await look();
    await happens();
    for (const ms of [MINUTE, MINUTE, HOUR]) {
      await look(ms);
      expect(waits()).toEqual(['Newer']);
    }
    zoho.mail({ subject: 'Once more', thread: mail.thread });
    await look();
    expect(waits()).toEqual(['Once more', 'Newer']);
  });

  it('shows a mail again that comes back into the Inbox and has no answer', async () => {
    await connected();
    const mail = zoho.mail();
    const inbox = mail.folder;
    await look();
    mail.folder = ARCHIVE;
    await look();
    expect(waits()).toEqual([]);
    mail.folder = inbox;
    await look();
    expect(waits()).toEqual([mail.subject]);
  });

  it('waits again after it was archived and put back, though Dusk started anew and other mails were sent', async () => {
    await connected();
    const mail = zoho.mail();
    const inbox = mail.folder;
    await look();
    mail.folder = ARCHIVE;
    await look();
    wait(1_000);
    zoho.mail({ folder: '9000000002005', from: 'kim@northwind.example', unread: false });
    await bench.restart();
    mail.folder = inbox;
    await look();
    expect(waits()).toEqual([mail.subject]);
  });

  const sentCalls = () => zoho.requests.filter(({ query }) => query.get('folderId') === '9000000002005').length;
  /** A mail that was answered, and then 2,100 others that the person wrote. Dusk starts anew. */
  const answeredLongAgo = async () => {
    await connected();
    const mail = zoho.mail({ subject: 'Answered' });
    await look();
    zoho.answer(mail);
    await look();
    for (let index = 0; index < 2_100; index++) zoho.mail({ folder: '9000000002005', from: 'kim@northwind.example', at: Date.now() + index + 1, unread: false });
    await bench.restart();
  };

  it('reads ten pages of sent mail once for a mail that waits no more, and not again in the next looks', async () => {
    await answeredLongAgo();
    const calls: number[] = [];
    for (let index = 0; index < 20; index++) {
      const before = sentCalls();
      await look(HOUR);
      calls.push(sentCalls() - before);
      expect(waits()).toEqual([]);
    }
    expect(calls).toEqual([11, ...Array(19).fill(1)]);
  });

  it('brings in new mails though the old sent mail cannot be read, and tries that again only later', async () => {
    await answeredLongAgo();
    zoho.instead = ({ query }) => (query.get('folderId') === '9000000002005' && Number(query.get('start')) > 1_000 ? { status: 500, body: '' } : undefined);
    wait(MINUTE);
    zoho.mail({ subject: 'New' });
    await look();
    expect(waits()).toEqual(['New']);
    const before = sentCalls();
    await look();
    expect(sentCalls() - before).toBe(1);
  });

  it('reads on when a list is shorter than it asked for', async () => {
    await connected();
    for (let index = 0; index < 20; index++) {
      wait(MINUTE);
      zoho.mail({ subject: `Mail ${index}` });
    }
    await look();
    expect(waits()).toHaveLength(20);
    // Zoho hands out five at a time, whatever is asked for.
    zoho.instead = (request) => {
      if (!isInbox(request) || request.query.get('limit') === '5') return undefined;
      request.query.set('limit', '5');
      return undefined;
    };
    await look();
    expect(waits()).toHaveLength(20);
  });

  it('reads at most once a minute, with two requests when nothing is new', async () => {
    zoho.mail({ unread: false });
    await connected();
    await look();
    const before = zoho.requests.length;
    await look();
    expect(zoho.requests.length - before).toBe(2);
    wait(MINUTE / 2);
    await bench.tick();
    expect(zoho.requests.length - before).toBe(2);
    // A pause that Zoho asks for holds.
    zoho.instead = () => ({ status: 429, headers: { 'retry-after': '600' }, body: '' });
    await look();
    const paused = zoho.requests.length;
    zoho.instead = undefined;
    await look();
    await look();
    expect(zoho.requests.length).toBe(paused);
    expect((await row()).status).toBe('connected');
    await look(10 * MINUTE);
    expect(zoho.requests.length).toBeGreaterThan(paused);
  });

  it('leaves out what programs write, and keeps lists that people write to', async () => {
    await connected();
    zoho.mail({ subject: 'Digest', from: 'no-reply@shop.example', sender: 'Shop' });
    zoho.mail({ subject: 'Newsletter', headers: { 'List-Unsubscribe': ['<https://shop.example/u>'] } });
    zoho.mail({ subject: 'Away', headers: { 'Auto-Submitted': ['auto-replied'] } });
    zoho.mail({ subject: 'Group', headers: { 'List-Unsubscribe': ['<mailto:x@group.example>'], 'List-Post': ['<mailto:all@group.example>'] } });
    await look();
    expect(waits()).toEqual(['Group']);
    const before = zoho.requests.length;
    await look();
    expect(zoho.requests.length - before).toBe(2);
  });

  it('is kept from no mail by an odd one', async () => {
    await connected();
    zoho.mail({ subject: 'Odd', odd: { receivedTime: 'yesterday' } });
    zoho.mail({ subject: 'Of another folder', odd: { folderId: ARCHIVE } });
    zoho.mail({ subject: 'Good' });
    await look();
    expect(waits()).toEqual(['Good']);
    expect((await row()).intake?.line).toBe('1 email waits on your reply. 1 email could not be read.');
  });

  it('shows the first lines of a mail that Zoho does not hand out', async () => {
    await connected();
    const mail = zoho.mail({ subject: 'Stuck', text: 'The first lines.' });
    zoho.mail({ subject: 'Good' });
    zoho.instead = ({ path }) => (path.endsWith(`/${mail.id}/content`) ? { status: 503, body: '' } : undefined);
    await look();
    expect(waits()).toEqual(['Good']);
    await look();
    expect(waits().sort()).toEqual(['Good', 'Stuck']);
    expect(item(mail)).toMatchObject({ fullText: 'The first lines.', linkedReply: { firstLines: true } });
  });

  it('shows a mail that says all in its subject', async () => {
    await connected();
    const mail = zoho.mail({ subject: 'Can you call me at 5?', html: '<div><br></div>' });
    await look();
    expect(item(mail)).toMatchObject({ state: 'needs_reply', fullText: 'Can you call me at 5?' });
  });

  it.each([
    ['apostrophes', `${"a'".repeat(100_000)} <team@studio.example>`, 'team@studio.example'],
    ['quotes that never end', '"\\'.repeat(200_000), 'dana@studio.example'],
  ])('reads a very long line of %s in no time', async (_name, field, recipient) => {
    await connected();
    const mail = zoho.mail({ headers: { 'Reply-To': [field] } });
    const before = performance.now();
    await look();
    expect(performance.now() - before).toBeLessThan(1_500);
    expect(item(mail).linkedReply?.recipient).toBe(recipient);
  });

  it('lets an earlier mail wait when the newest says nothing', async () => {
    await connected();
    zoho.mail({ subject: 'A question', thread: '822' });
    wait(MINUTE);
    zoho.mail({ subject: 'Re: A question', thread: '822', html: '<div><img src="https://studio.example/a.png"></div>' });
    await look();
    expect(waits()).toEqual(['A question']);
    expect(JSON.stringify(bench.store.listComms())).not.toContain('a.png');
  });
});

describe('Whether reading marks a mail', () => {
  it('tries one mail, and reads all others once that one is still unread', async () => {
    const mails = [1, 2, 3].map((index) => zoho.mail({ subject: `Mail ${index}`, at: Date.now() - index * MINUTE }));
    await connected();
    expect(mails.every((mail) => mail.unread)).toBe(true);
    expect(mails.map((mail) => item(mail).linkedReply?.firstLines)).toEqual([undefined, undefined, undefined]);
    expect(zoho.requests.filter((request) => request.query.get('status') === 'unread')).toHaveLength(3);
  });

  it('opens no other unread mail when that one was marked, says so, and tries again a day later', async () => {
    zoho.marks = true;
    const mails = [1, 2, 3].map((index) => zoho.mail({ subject: `Mail ${index}`, at: Date.now() - index * MINUTE, text: `The words of mail ${index}.` }));
    await connected();
    expect(mails.map((mail) => mail.unread)).toEqual([false, true, true]);
    expect(waits()).toEqual(['Mail 1', 'Mail 2', 'Mail 3']);
    expect(item(mails[1])).toMatchObject({ fullText: 'The words of mail 2.', linkedReply: { firstLines: true } });
    expect((await row()).intake?.line).toBe('3 emails wait on your reply. Only the first lines of unread mails show, because reading more marks them as read in Zoho.');
    const later = zoho.mail({ subject: 'Later' });
    const opened = zoho.mail({ subject: 'Opened', unread: false });
    await look();
    expect([later.unread, textsOf(later), textsOf(opened)]).toEqual([true, 0, 1]);
    // A day later one more mail is tried. By then Zoho leaves it alone, and the short ones become whole.
    zoho.marks = false;
    const next = zoho.mail({ subject: 'The next day', at: Date.now() + 25 * HOUR });
    await look(25 * HOUR);
    expect([textsOf(next), next.unread]).toEqual([1, true]);
    await look();
    expect(mails.concat(later).map((mail) => item(mail).linkedReply?.firstLines)).toEqual([undefined, undefined, undefined, undefined]);
    expect((await row()).intake?.line).toBe('6 emails wait on your reply');
    expect(waits()).toHaveLength(6);
  });

  it.each([
    ['its headers do not come', ({ path }: ZohoRequest) => path.endsWith('/header')],
    ['the second list of unread mails does not come', ({ query }: ZohoRequest) => query.get('status') === 'unread' && zoho.mails.some((mail) => !mail.unread)],
  ])('costs one mark in a day, also when %s', async (_name, isLost) => {
    zoho.marks = true;
    zoho.instead = (request) => (isLost(request) ? { status: 503, body: '' } : undefined);
    await connected();
    for (let index = 0; index < 4; index++) {
      zoho.mail();
      await look();
    }
    await bench.restart();
    zoho.instead = undefined;
    zoho.mail();
    await look();
    await look();
    expect(zoho.mails.filter((mail) => !mail.unread)).toHaveLength(1);
    expect(waits()).toHaveLength(5);
  });

  it('tries only a mail that stands on the list of unread ones itself', async () => {
    zoho.marks = true;
    for (let index = 0; index < 201; index++) zoho.mail({ at: Date.now() - MINUTE });
    await connected();
    expect(zoho.mails.filter((mail) => !mail.unread)).toHaveLength(1);
  });

  it('tries one of the short ones a day later when nothing new came, and reads one that the person opened', async () => {
    zoho.marks = true;
    const [opened, short] = [2, 1].map((minutes) => zoho.mail({ at: Date.now() - minutes * MINUTE }));
    zoho.mail();
    await connected();
    expect([opened, short].map((mail) => item(mail).linkedReply?.firstLines)).toEqual([true, true]);
    opened.unread = false;
    await look(25 * HOUR);
    await look();
    expect([opened, short].map((mail) => item(mail).linkedReply?.firstLines)).toEqual([undefined, undefined]);
    expect(short.unread).toBe(false);
  });

  it('takes a mail that the person opened at that moment for a marked one, and stays careful for a day', async () => {
    const mail = zoho.mail({ subject: 'Opened just now' });
    const other = zoho.mail({ subject: 'Other', at: Date.now() - MINUTE });
    zoho.afterRead = (read) => { read.unread = false; };
    await connected();
    expect([textsOf(mail), textsOf(other)]).toEqual([1, 0]);
    expect(waits()).toHaveLength(2);
  });

  it('calls no address that changes a mail', async () => {
    // The stand-in throws at any other address, and logs every request.
    const mail = zoho.mail();
    await connected();
    zoho.answer(mail);
    await look();
    expect(zoho.requests.filter(({ host, method }) => host.startsWith('mail.') && method !== 'GET')).toEqual([]);
  });
});

