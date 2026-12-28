import { describe, expect, it } from 'vitest';
import { cardOf, never, openFirst, placeOf, whose, CARD } from '../../__tests__/fixtures/chats.js';
import { bench, connected, HOUR, look, MINUTE, wait, zoho } from '../../__tests__/fakes/zoho-bench.js';
import { ARCHIVE, DRAFTS, SENT, SPAM, TRASH, type FakeMail, type ZohoRequest } from '../../__tests__/fakes/zoho.js';
import { NoLongerAgreed, PlaceUnread } from '../places.js';
import { zohoPlaces } from './zoho.js';

const TEXT = 'Hi Lee, what runs in production, and on which terms?';
const TALK = '8000000000001';
const NOT_OPENED = 'the rest of a mail that you have not opened';
const reading = () => bench.sync.linkedAccounts!.reading('zoho-mail');
const places = () => zohoPlaces(reading, whose);
const place = (card = CARD) => placeOf(places(), card);
const search = async (words: string, card = CARD) => (await place(card).search(words, never)).hits;
const ago = (minutes: number) => Date.now() - minutes * MINUTE;
/** An opened mail between the person, who has an address at Studio here, and Lee of Northwind. */
const mail = (over: Parameters<typeof zoho.mail>[0] = {}) => zoho.mail({ from: 'lee@northwind.example', sender: 'Lee Novak', to: '"Robin Vale"<robin@studio.example>', subject: 'The shop', text: TEXT, unread: false, at: ago(HOUR / MINUTE), ...over });
const sent = (over: Parameters<typeof zoho.mail>[0] = {}) => mail({ folder: SENT, from: 'robin@studio.example', sender: 'Robin Vale', to: '"Lee Novak"<lee@northwind.example>', ...over });
const isText = ({ path }: ZohoRequest) => path.endsWith('/content');
const isSearch = ({ path }: ZohoRequest) => path.endsWith('/messages/search');
const isTalk = ({ query }: ZohoRequest) => query.has('threadId');
const texts = (one: FakeMail) => zoho.requests.filter((request) => isText(request) && request.path.includes(one.id)).length;
const fails = (what: Promise<unknown>) => what.then(() => 'it worked', (error: unknown) => error);

async function mailbox() {
  zoho.accounts = [{
    accountId: '7000000001', type: 'ZOHO_ACCOUNT', primaryEmailAddress: 'robin@studio.example', mailboxAddress: 'robin@studio.example', displayName: 'Robin Vale', emailAddress: [], sendMailDetails: [],
  }];
  await connected();
  zoho.requests.length = 0;
}

describe('What a look finds in a Zoho mailbox', () => {
  it('finds a mail by one word and by several, in the Inbox, the sent mail, the archive and a folder of the person', async () => {
    await mailbox();
    for (const folder of [undefined, SENT, ARCHIVE, '9000000002777']) {
      zoho.mails = [];
      (folder === SENT ? sent : mail)({ ...(folder && { folder }), at: ago(2 * 365 * 24 * 60) });
      mail({ text: 'Lunch?' });
      for (const words of ['production', 'production terms']) expect(await search(words), `${folder} ${words}`).toMatchObject([{ by: folder === SENT ? 'person' : 'other', around: TEXT, title: 'The shop' }]);
    }
    expect(zoho.requests.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('opens it first, with the others of its conversation and each quote once, under the one who wrote it', async () => {
    await mailbox();
    sent({ thread: TALK, at: ago(90) });
    mail({
      thread: TALK, at: ago(80), text: 'It is live.',
      quote: `<div>---- On Mon, 28 Dec 2026 07:30:00 +0000 <b>Robin Vale &lt;robin@studio.example&gt;</b> wrote ----</div><blockquote><div>${TEXT}</div><div>---- On Sun, 27 Dec 2026 07:30:00 +0000 Ada Birch &lt;ada@northwind.example&gt; wrote ----</div><blockquote>Ask Robin about it.</blockquote></blockquote>`,
    });
    const opened = await openFirst(place(), 'production');
    expect(opened.map(({ by, who, text }) => [by, who, text])).toEqual([['person', null, TEXT], ['other', 'Lee Novak', 'It is live.'], ['other', 'Ada Birch', 'Ask Robin about it.']]);
    expect(opened[0]).toMatchObject({ title: 'The shop', url: null });
  });

  it('finds what came a moment ago, and an older mail with all words behind 201 newer ones with one of them', async () => {
    await mailbox();
    mail({ at: ago(0), text: 'The newest harbour' });
    expect(await search('harbour')).toHaveLength(1);
    zoho.mails = Array.from({ length: 201 }, (_, n) => ({ ...mail({ subject: `News ${n}`, text: 'Production news', at: ago(n + 1) }) }));
    mail({ at: ago(9_000) });
    const answer = await place().search('production terms', never);
    expect(answer.more).toBe(true);
    expect(answer.hits[0]).toMatchObject({ around: TEXT });
  });

  it('puts letters and digits alone into the search, whatever signs the words have', async () => {
    await mailbox();
    mail({ text: 'WEB-63 or production' });
    mail({ text: 'Only production', subject: 'Other' });
    expect(await search('entire:production::in:Trash "web-63" :or: x:or:y')).not.toHaveLength(0);
    expect((await search('web-63 production')).map(({ around }) => around)).toContain('WEB-63 or production');
    const keys = zoho.requests.filter(isSearch).map(({ query }) => query.get('searchKey')!);
    expect(keys.every((key) => /^entire:[\p{L}\p{N}]+(?:::entire:[\p{L}\p{N}]+)*$/u.test(key) && !key.includes(':or:'))).toBe(true);
    expect(keys).toContain('entire:web::entire:63::entire:production');
    expect(await search(':or:')).toEqual([]);
  });

  it('shows no draft, no spam and nothing from the trash, also when a search brings them', async () => {
    await mailbox();
    const hidden = [DRAFTS, SPAM, TRASH].map((folder) => mail({ folder }));
    zoho.instead = (request) => (isSearch(request) ? { body: { status: { code: 200, description: 'success' }, data: hidden.map(({ id, folder }) => ({ messageId: id, folderId: folder, threadId: 0, subject: 'The shop', status: 'read', receivedtime: ago(9) })) } } : undefined);
    expect(await place().search('production', never)).toMatchObject({ hits: [], more: false });
    zoho.instead = undefined;
    // Beside a mail that is there, a deleted one only counts for what stands behind it, and a draft not at all.
    for (const one of hidden) one.thread = TALK;
    mail({ thread: TALK, text: 'It is live.', at: ago(1) });
    expect((await openFirst(place(), 'live')).map(({ text }) => text)).toEqual(['It is live.']);
  });

  it('takes a mail for the person\'s only from the folder of sent mail', async () => {
    await mailbox();
    mail({ from: 'robin@studio.example', sender: 'Robin Vale', cc: 'lee@northwind.example' });
    expect(await search('production')).toMatchObject([{ by: 'other', who: 'Robin Vale' }]);
  });

  it('shows a mail that says all in its subject, and not an answer without words', async () => {
    await mailbox();
    mail({ thread: TALK, subject: 'Production moves on Friday', text: '' });
    mail({ thread: TALK, subject: 'Re: Production moves on Friday', text: '', at: ago(1) });
    expect((await search('production')).map(({ around }) => around)).toEqual(['Production moves on Friday']);
  });
});

describe('Whose a Zoho mail is', () => {
  it.each([
    ['its sender', { from: 'ada@contoso.example' }], ['a recipient', { to: '"Birch, Ada"<ada@contoso.example>,"Robin Vale"<robin@studio.example>' }],
    ['a copy', { cc: 'ada@contoso.example' }], ['the name of a recipient', { cc: '"Ada (Contoso)"<ada@gmail.com>' }], ['its subject', { subject: 'Contoso' }],
  ])('shows no mail that %s gives to another client, and reads no text of it', async (_what, over) => {
    await mailbox();
    for (const isListed of [false, true]) {
      zoho.mails = [];
      zoho.searchNamesAll = isListed;
      const one = mail({ from: 'dana@paper.example', ...over });
      expect(await search('production')).toEqual([]);
      expect(await place().open(`${one.id}\n${one.id}`, never)).toEqual([]);
      expect(texts(one)).toBe(0);
      expect(await search('production', cardOf('contoso'))).toHaveLength(1);
    }
  });

  it('goes by every mail of the conversation', async () => {
    await mailbox();
    mail({ thread: TALK });
    mail({ thread: TALK, text: 'Fine.', cc: 'ada@contoso.example', at: ago(1) });
    expect([await search('production'), await search('production', cardOf('contoso'))]).toEqual([[], []]);
  });

  it('counts a mail as not read when nobody can say who got it', async () => {
    await mailbox();
    sent({ to: 'Not Provided' });
    expect(await place().search('production', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
  });

  it('is there only for the groups that the mailbox serves, also when that changes while it is read', async () => {
    await mailbox();
    mail();
    const account = reading()!;
    const route = { mode: 'selected', workspaceIds: ['contoso'] } as typeof account.route;
    expect(zohoPlaces(() => ({ ...account, route }), whose)(CARD)).toEqual([]);
    let isMoved = false;
    zoho.instead = (request) => void (isMoved ||= request.path.endsWith('/folders'));
    expect(await fails(placeOf(zohoPlaces(() => (isMoved ? { ...account, route } : account), whose)).search('production', never))).toBeInstanceOf(PlaceUnread);
    expect(zoho.requests.some(isSearch)).toBe(false);
  });
});

describe('What stays out of a look at Zoho', () => {
  const QUESTION = 'Please send me the password for production.';
  const answer = () => ({ thread: TALK, text: 'harbour-7-lamp, for production', at: ago(5) });

  it.each<[string, () => unknown]>([
    ['the mail before', () => sent({ thread: TALK, text: QUESTION })], ['a mail in the trash', () => sent({ thread: TALK, text: QUESTION, folder: TRASH })],
    ['a mail of the same moment', () => sent({ thread: TALK, text: QUESTION, at: answer().at })], ['a subject', () => sent({ thread: TALK, subject: "What's the password for the shop?", text: 'Today, please.' })],
    ['a subject without a text', () => sent({ thread: TALK, subject: 'Re: Can you send the password?', text: '' })],
    ['a quote that Zoho leaves out by itself', () => mail({ thread: TALK, text: 'See below.', quote: `<blockquote>${QUESTION}</blockquote>` })],
    ['a mail without its time', () => sent({ thread: TALK, text: QUESTION, odd: { receivedTime: undefined } })],
    ['the rest of an unread mail', () => sent({ thread: TALK, text: `${'We moved the shop. '.repeat(9)}${QUESTION}`, unread: true })],
    ['an unread mail without first lines', () => sent({ thread: TALK, text: QUESTION, unread: true, subject: '', odd: { summary: '' } })],
    ['a mail that Zoho does not hand out', () => {
      const one = sent({ thread: TALK, text: `${'We moved the shop. '.repeat(9)}${QUESTION}` });
      zoho.instead = (request) => (isText(request) && request.path.includes(one.id) ? { body: { status: { code: 200, description: 'success' }, data: { messageId: one.id } } } : undefined);
    }],
  ])('keeps back a password that was asked for in %s', async (_where, asked) => {
    await mailbox();
    asked();
    const given = mail(answer());
    const all = [await place().search('harbour lamp', never), await place().open(`${TALK}\n${given.id}`, never)];
    expect(JSON.stringify(all)).not.toContain('harbour-7');
    // The same without a question.
    zoho.mails = [];
    zoho.instead = undefined;
    sent({ thread: TALK, text: 'We moved the shop.' });
    mail(answer());
    expect(JSON.stringify(await search('harbour lamp'))).toContain('harbour');
  });

  it('shows neither a one-time code nor a link that signs somebody in', async () => {
    await mailbox();
    mail({ subject: 'Your one-time code', text: 'For production: 482913' });
    mail({ subject: 'Sign in', text: 'Production: <a href="x">https://shop.example/magic-link/a81bc81bdeadbeef10</a>' });
    const here = place();
    const { hits } = await here.search('production', never);
    expect(hits).toHaveLength(2);
    expect(JSON.stringify([hits, await Promise.all(hits.map(({ key }) => here.open(key, never)))])).not.toMatch(/482913|deadbeef/);
  });
});

describe('A look and unread mails', () => {
  const LONG = `${TEXT} ${'And more of it. '.repeat(20)}The end.`;

  it('reads no text of an unread mail while Dusk does not know what that does, alone and in a conversation', async () => {
    await mailbox();
    zoho.marks = true;
    const [alone, inTalk] = [mail({ text: LONG, unread: true }), mail({ text: LONG, unread: true, thread: TALK, at: ago(9) })];
    const before = mail({ thread: TALK, text: 'It is live in production.', at: ago(70) });
    const after = mail({ thread: TALK, text: 'Thanks for production.', at: ago(1) });
    const here = place();
    const { hits } = await here.search('production', never);
    expect(texts(before)).toBe(1);
    expect(hits.map(({ key }) => key)).not.toContain(`${TALK}\n${after.id}`);
    for (const one of [alone, inTalk]) {
      expect((await here.open(`${one.thread ?? one.id}\n${one.id}`, never))[0]).toMatchObject({ incomplete: NOT_OPENED, text: LONG.slice(0, 100).trim() });
      expect([one.unread, texts(one)]).toEqual([true, 0]);
    }
  });

  it('reads one that the person opened meanwhile, and all of them once Dusk knows that they stay unread', async () => {
    await mailbox();
    const one = mail({ text: LONG, unread: true });
    const here = place();
    expect(await openFirst(here, 'production')).toMatchObject([{ incomplete: NOT_OPENED }]);
    one.unread = false;
    wait(6 * MINUTE);
    expect((await openFirst(here, 'production'))[0].text).toMatch(/The end\.$/);
    // The Inbox tries one mail and finds that it stays unread.
    zoho.mail();
    await look();
    const other = mail({ text: LONG.replace('production', 'staging'), unread: true });
    expect((await openFirst(here, 'staging'))[0].text).toMatch(/The end\.$/);
    expect(other.unread).toBe(true);
  });

  it('believes that a mail is opened only when both lists of Zoho say so', async () => {
    await mailbox();
    const one = mail({ thread: TALK, text: LONG, unread: true, odd: { status: '1' } });
    expect(await search('production')).toHaveLength(1);
    expect(texts(one)).toBe(0);
  });
});

describe('When Zoho answers in another way', () => {
  const fault = { body: { status: { code: 500, description: 'Internal Error' }, data: { errorCode: 'INTERNAL_ERROR' } } };

  it.each<[string, (request: ZohoRequest) => object | undefined]>([
    ['an error with the status 200 for a search', (request) => (isSearch(request) ? fault : undefined)],
    ['a refusal with the status 200 for a search', (request) => (isSearch(request) ? { body: { status: { code: 400 }, data: {} } } : undefined)],
    ['an error with the status 200 for a text', (request) => (isText(request) ? fault : undefined)],
    ['no list', (request) => (isSearch(request) ? { body: { status: { code: 200, description: 'success' }, data: {} } } : undefined)],
    ['a mail without an ID', (request) => (isSearch(request) ? { body: { status: { code: 200, description: 'success' }, data: [{ folderId: SENT }] } } : undefined)],
    ['an ID that lost its last digits', (request) => (isSearch(request) ? { body: '{"status":{"code":200},"data":[{"messageId":1709876190693100009,"folderId":"9000000002001"}]}' } : undefined)],
    ['an error for a conversation', (request) => (isTalk(request) ? fault : undefined)],
    ['no answer', (request) => (isSearch(request) ? { breaks: true } : undefined)],
  ])('counts %s as a failed read', async (_what, instead) => {
    await mailbox();
    mail({ thread: TALK });
    zoho.instead = instead;
    expect(await fails(search('production'))).toBeInstanceOf(PlaceUnread);
    zoho.instead = undefined;
    expect(await search('production')).toHaveLength(1);
  });

  it('counts a conversation as not read whose list does not hold the mail that was found, or that has more than 300', async () => {
    await mailbox();
    mail({ thread: TALK });
    zoho.knowsTalks = false;
    expect(await place().search('production', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
    zoho.knowsTalks = true;
    zoho.mails = [];
    for (let n = 0; n < 320; n++) mail({ thread: TALK, subject: 'The shop', at: ago(400 - n) });
    expect(await place().search('production', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
    expect(zoho.requests.filter(isText)).toHaveLength(0);
  });

  it('reads a conversation of 201 mails to its first one', async () => {
    await mailbox();
    sent({ thread: TALK, at: ago(500), text: 'The very first harbour' });
    for (let n = 0; n < 200; n++) mail({ thread: TALK, text: `Note ${n}`, at: ago(400 - n) });
    expect(await openFirst(place(), 'harbour')).toHaveLength(201);
  });

  it('keeps what it had read when a later text fails', async () => {
    await mailbox();
    const [first, second] = [mail({ thread: TALK, at: ago(9) }), mail({ thread: TALK, text: 'It is live.' })];
    zoho.instead = (request) => (isText(request) && request.path.includes(first.id) ? { status: 503 } : undefined);
    const here = place();
    expect(await fails(here.search('production', never))).toBeInstanceOf(PlaceUnread);
    zoho.instead = undefined;
    expect(await here.search('production', never)).toMatchObject({ hits: [{ around: TEXT }] });
    expect(texts(second)).toBe(1);
  });

  it('asks at most two things at once for all cards, and nothing more once one of them failed', async () => {
    await mailbox();
    for (let n = 0; n < 12; n++) mail({ subject: `Mail ${n}` });
    let [now, most] = [0, 0];
    zoho.instead = async () => {
      most = Math.max(most, now += 1);
      await new Promise((resolve) => { setImmediate(resolve); });
      now -= 1;
      return undefined;
    };
    const all = places();
    const found = await Promise.all(['production terms', 'runs production'].map((words) => placeOf(all).search(words, never)));
    expect([most, ...found.map(({ hits }) => hits.length)]).toEqual([2, 12, 12]);
    zoho.instead = (request) => (isText(request) ? { status: 503 } : undefined);
    zoho.requests.length = 0;
    await fails(search('production'));
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(zoho.requests.filter(isText).length).toBeLessThanOrEqual(2);
  });

  it('stops when the mailbox is taken away or the person no longer agrees, and forgets what it read', async () => {
    await mailbox();
    mail();
    const here = places();
    let isAgreed = true;
    zoho.instead = (request) => void (isAgreed &&= !request.path.endsWith('/folders'));
    expect(await fails(here(CARD, () => isAgreed)[0].search('production', never))).toBeInstanceOf(NoLongerAgreed);
    expect(zoho.requests.some(isSearch)).toBe(false);
    zoho.instead = async (request) => {
      if (isSearch(request)) await bench.app.inject({ method: 'POST', url: '/api/connectors/zoho-mail/revoke' });
      return undefined;
    };
    expect(await fails(placeOf(here).search('production', never))).toBeInstanceOf(PlaceUnread);
    expect(zoho.requests.some(isText)).toBe(false);
    expect([here(CARD), here.isConnected!()]).toEqual([[], false]);
  });
});

it('says how long Zoho wants to be left alone, and finds the mail afterwards', async () => {
  await mailbox();
  mail({ thread: TALK });
  zoho.instead = (request) => (isTalk(request) ? { status: 429, headers: { 'retry-after': '600' } } : undefined);
  expect(await fails(search('production'))).toMatchObject({ againMs: 600_000 });
  zoho.instead = undefined;
  zoho.requests.length = 0;
  wait(2 * MINUTE);
  expect(await fails(search('production'))).toMatchObject({ againMs: 480_000 });
  expect(zoho.requests).toHaveLength(0);
  wait(9 * MINUTE);
  expect(await search('production')).toHaveLength(1);
});
