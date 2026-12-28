import { describe, expect, it, vi } from 'vitest';
import { PlaceUnread } from '../places.js';
import { CARD, accountOf, cardOf, never, openFirst, placeOf, whose } from '../../__tests__/fixtures/chats.js';
import { signsIn, withoutSignInLinks } from './links.js';
import { partsOfMail, talkOfMails, textOfHtml } from './mail.js';
import { missivePlaces } from './missive.js';
import { outlookPlaces } from './outlook.js';
import { heldIn } from './talk.js';

const TEXT = 'Hi Kim, what runs in production, and on which terms?';

describe('a mail', () => {
  it.each([
    ['Sure.\n\nOn Mon, 3 Nov 2025 at 10:12, Lee Novak <lee@northwind.example> wrote:\n> The key is at the desk.\n> Bring it back.', 'Lee Novak'],
    ['Sure.\n\n________________________________\nFrom: Lee Novak <lee@northwind.example>\nSent: Monday, 3 November 2025 10:12\nTo: Kim Sato\nSubject: The key\n\nThe key is at the desk.\nBring it back.', 'Lee Novak'],
    ['Sure.\n\nAm 03.11.2025 um 10:12 schrieb Lee Novak:\n> The key is at the desk.\n> Bring it back.', 'Lee Novak'],
    ['Sure.\n\n-----Original Message-----\nFrom: Lee Novak\nSent: Monday\nSubject: The key\n\nThe key is at the desk.\nBring it back.', 'Lee Novak'],
    ['Sure.\n\n> The key is at the desk.\n> Bring it back.', null],
  ])('leaves a quote to whoever wrote it first: %s', (text, who) => {
    expect(partsOfMail(text)).toEqual({ own: 'Sure.', quotes: [{ who, text: 'The key is at the desk.\nBring it back.', ...(text.includes('Subject:') && { subject: 'The key' }) }] });
  });

  it('knows a quote in HTML', () => {
    expect(partsOfMail(textOfHtml('<p>Sure.</p><blockquote><p>The key is at the desk.</p></blockquote><p>Kim</p>'))).toEqual({ own: 'Sure.\n\nKim', quotes: [{ who: null, text: 'The key is at the desk.' }] });
  });

  it('brings a quote once, never as the person\'s, and leaves it out where the mail itself is there', () => {
    const at = '2026-11-03T10:00:00Z';
    const { talk } = talkOfMails([
      { id: 'a', by: 'other', who: 'Lee', at, own: 'The key is at the desk.', quotes: [] },
      { id: 'b', by: 'person', who: null, at, own: 'Thanks.', quotes: [{ who: 'Lee', text: 'The key is at the desk.' }, { who: 'Robin Vale', text: 'Where is the key?' }] },
      { id: 'c', by: 'other', who: 'Kim', at, own: 'Fine.', quotes: [{ who: 'Robin Vale', text: 'Where is the key?' }] },
    ], 'The key', null);
    expect(talk.lines.map(({ by, who, text }) => [by, who, text])).toEqual([
      ['other', 'Lee', 'The key is at the desk.'], ['other', 'Robin Vale', 'Where is the key?'], ['person', null, 'Thanks.'], ['other', 'Kim', 'Fine.'],
    ]);
  });

  it('knows a quote by all of its words and not by how it begins, whatever marks and breaks a program adds', () => {
    const mail = { by: 'other' as const, who: 'Kim', at: '2026-11-03T10:00:00Z' };
    const text = `The weekly status. ${'All is on time. '.repeat(20)}See https://shop.example/status for more.`;
    const linesWith = (quote: string) => talkOfMails([{ ...mail, id: 'a', own: text, quotes: [] }, { ...mail, id: 'b', own: 'Fine.', quotes: [{ who: 'Kim', text: quote }] }], null, null).talk.lines.length;
    expect(linesWith(text.replace('The weekly', '*The*\nweekly').replace('https://shop.example/status', '<https://links.example/?u=shop> *'))).toBe(2);
    expect(linesWith(`${text} Who has the key?`)).toBe(3);
  });

  it('shows an ordinary conversation in which each mail quotes all before it as one line for each mail', () => {
    let before = '';
    const mails = Array.from({ length: 14 }, (_, n) => {
      const own = `Point ${n} of the plan is done.\nKim`;
      const text = before ? `${own}\n\nOn Mon, 2 Mar 2026 at 10:${10 + n}, Kim Sato <kim@northwind.example> wrote:\n${before.split('\n').map((line) => `> ${line}`).join('\n')}` : own;
      before = text;
      return { id: `m${n}`, by: 'other' as const, who: 'Kim', at: `2026-03-02T10:${10 + n}:00Z`, ...partsOfMail(text) };
    });
    const { lines } = talkOfMails(mails, 'The plan', null).talk;
    expect(lines.map(({ text }) => text)).toEqual(mails.map(({ own }) => own));
    expect(heldIn({ title: null, url: null, lines }, ['plan'])).toHaveLength(14);
  });

  it('keeps back a mail that ends within a quote', () => {
    const mail = { id: 'a', by: 'other' as const, who: 'Kim', at: null, own: 'It is in production.', quotes: [{ who: 'Robin Vale', text: 'Which one of' }] };
    expect([false, true].map((isCut) => heldIn(talkOfMails([{ ...mail, isCut }], null, null).talk, ['production']).length)).toEqual([1, 0]);
  });

  it('stands for nothing when it says nothing of its own', () => {
    const { talk, at } = talkOfMails([
      { id: 'a', by: 'other', who: 'Lee', at: null, own: '', quotes: [] }, { id: 'b', by: 'other', who: 'Kim', at: null, own: 'Fine.', quotes: [] },
      { id: 'c', by: 'other', who: 'Lee', at: null, own: '', quotes: [{ who: 'Ada', text: 'Passed on.' }] },
    ], null, null);
    expect([...at].map(([id, index]) => [id, talk.lines[index].text])).toEqual([['b', 'Fine.'], ['c', 'Passed on.']]);
  });

  it.each([
    ['https://shop.example/magic-link/a81bc81bdeadbeef10', true], ['https://shop.example/reset-password?token=a81bc81bdeadbeef', true],
    ['https://login.shop.example/verify?code=482913', true], ['https://meet.example/invite/Xy72hhQk29', true], ['https://robin:lamp@shop.example/', true],
    ['https://docs.shop.example/d/1aBcD2eFgH3iJkL4/edit', false], ['https://github.com/example/shop/pull/12', false], ['https://shop.example/pricing?plan=team', false],
    ['https://shop.example/#/magic-link/birch9pollen12', true], ['https://shop.example/#!/login?token=a81bc81bdeadbeef', true], ['https://shop.example/magic-link#birch9pollen12', true], ['https://shop.example/magic-link#7cc21469-385f-4fc2-9d21-8443fd1ab120', true],
    ['https://docs.shop.example/pages#7cc21469-385f-4fc2-9d21-8443fd1ab120', false],
    ['https://docs.shop.example/auth/setup#step-2-configure', false], ['https://shop.example/#/orders/2026-12-04', false], ['https://video.example/watch?v=abc&t=120s', false], ['https://shop.example/?k=a81bc81bdeadbeef', true],
  ])('knows a link that signs somebody in: %s', (link, signs) => {
    expect(signsIn(link)).toBe(signs);
    expect(withoutSignInLinks(`See ${link}.`)).toBe(signs ? 'See [redacted]' : `See ${link}.`);
  });
});

// ---- Outlook ----

interface GraphMail { id: string; conversation: string; folder?: string; from?: string; to?: string; bcc?: string; subject?: string; text: string; at: string; isDraft?: boolean }
/** `most`: Microsoft can send fewer mails of a conversation than were asked for, and more behind them. */
const graph = (mails: GraphMail[], most = 100) => accountOf((name, params) => {
  const page = params.has('$search') ? 100 : most;
  if (name.startsWith('mailFolders/')) return { id: `id-${name.split('/')[1]}` };
  const filter = /^conversationId eq '(.+)'$/.exec(params.get('$filter') ?? '')?.[1].replaceAll("''", "'");
  const words = params.get('$search')?.replaceAll('"', '').toLowerCase().split(' ');
  const held = mails.filter((one) => (words ? words.every((word) => `${one.subject} ${one.from} ${one.text}`.toLowerCase().includes(word)) : one.conversation === filter));
  const sorted = held.toSorted((a, b) => b.at.localeCompare(a.at)).slice(Number(params.get('$skip') ?? 0));
  return {
    value: sorted.slice(0, page).map(({ id, conversation, folder = 'inbox', from = 'kim@northwind.example', to = 'me@studio.example', bcc, subject = 'The shop', text, at, isDraft = false }) => ({
      id, conversationId: conversation, parentFolderId: `id-${folder}`, subject, isDraft, sentDateTime: at, webLink: `https://outlook.example/${id}`,
      from: { emailAddress: { address: from, name: from.split('@')[0] } }, toRecipients: [{ emailAddress: { address: to } }], ccRecipients: [], bccRecipients: bcc ? [{ emailAddress: { address: bcc } }] : [], body: { content: text },
    })), ...(sorted.length > page && { '@odata.nextLink': `https://graph.example/v1.0/me/messages?${new URLSearchParams({ ...Object.fromEntries(params), $skip: String(Number(params.get('$skip') ?? 0) + page) })}` }),
  };
});

describe('Outlook in a look', () => {
  const place = (account: ReturnType<typeof graph>, card = CARD) => placeOf(outlookPlaces(() => account, whose), card);

  it('finds a mail that the person sent years ago and opens it first, with the others of its conversation', async () => {
    const account = graph([
      { id: 'm1', conversation: "c'1", folder: 'sentitems', from: 'me@studio.example', to: 'kim@northwind.example', text: TEXT, at: '2023-03-01T09:00:00Z' },
      { id: 'm2', conversation: "c'1", text: `It is live.\n\nOn Wed, 1 Mar 2023 at 09:00, Robin Vale <me@studio.example> wrote:\n> ${TEXT}`, at: '2023-03-02T09:00:00Z' },
      ...Array.from({ length: 120 }, (_, n) => ({ id: `x${n}`, conversation: `x${n}`, text: 'Production news', at: `2026-01-01T09:${String(n % 60).padStart(2, '0')}:00Z` })),
    ]);
    const { hits, more } = await place(account).search('production terms', never);
    expect(hits.map(({ by, who }) => [by, who]).slice(0, 1)).toEqual([['person', null]]);
    expect(more).toBe(true);
    const opened = await place(account).open(hits[0].key, never);
    expect(opened.map(({ by, who, text }) => [by, who, text])).toEqual([['person', null, TEXT], ['other', 'kim', 'It is live.']]);
    expect(opened[0]).toMatchObject({ id: hits[0].key, title: 'The shop', url: 'https://outlook.example/m2' });
    expect(account.asked.every((path) => /^(?:messages\?|mailFolders\/\w+\?)/.test(path))).toBe(true);
  });

  it('finds this client\'s mail behind many of another client with the same words', async () => {
    const at = (n: number) => `2026-03-01T09:${String(n).padStart(2, '0')}:00Z`;
    const others = Array.from({ length: 45 }, (_, n) => ({ id: `o${n}`, conversation: `o${n}`, from: 'ada@contoso.example', text: 'The production terms', at: at(n + 10) }));
    expect(await place(graph([...others, { id: 'm', conversation: 'c', text: 'Our production terms', at: at(1) }])).search('production terms', never))
      .toMatchObject({ hits: [{ around: 'Our production terms' }], heldBy: { production: 1, terms: 1 } });
  });

  it('takes a mail in the inbox for somebody else\'s, also with the person\'s own address above it', async () => {
    expect(await openFirst(place(graph([{ id: 'm', conversation: 'c', from: 'me@studio.example', to: 'kim@northwind.example', text: TEXT, at: '2026-03-01T09:00:00Z' }])), 'production')).toMatchObject([{ by: 'other', who: 'me' }]);
  });

  it('shows no mail of another client, and no draft, spam or deleted one', async () => {
    const at = '2026-03-01T09:00:00Z';
    const account = graph([
      { id: 'other', conversation: 'o', from: 'ada@contoso.example', text: TEXT, at }, { id: 'draft', conversation: 'd', text: TEXT, at, isDraft: true },
      { id: 'spam', conversation: 's', folder: 'junkemail', text: TEXT, at }, { id: 'gone', conversation: 'g', folder: 'deleteditems', text: TEXT, at },
    ]);
    expect((await place(account).search('production', never)).hits).toEqual([]);
    expect(await place(account).open('o\nother', never)).toEqual([]);
    expect((await place(account, cardOf('contoso')).search('production', never)).hits).toHaveLength(1);
    account.route = { mode: 'selected', workspaceIds: ['contoso'] } as never;
    expect(outlookPlaces(() => account, whose)(CARD)).toEqual([]);
  });

  it('shows neither a code nor what was answered to a question for a password', async () => {
    const account = graph([
      { id: 'q', conversation: 'c', folder: 'sentitems', text: 'Please send me the password for production.', at: '2026-03-01T09:00:00Z' },
      { id: 'a', conversation: 'c', text: 'harbour-7-lamp, for production', at: '2026-03-01T10:00:00Z' },
      { id: 'b', conversation: 'b', text: 'Your verification code for production: 482913', at: '2026-03-01T11:00:00Z' },
    ]);
    const { hits } = await place(account).search('production', never);
    expect(JSON.stringify([hits, await place(account).open('c\na', never)])).not.toMatch(/harbour|482913/);
    expect(hits).toHaveLength(2);
  });

  const QUESTION = 'Please send me the password for production.';
  const [FIRST, THEN] = ['2026-03-01T09:00:00Z', '2026-03-01T10:00:00Z'];
  const answer = { id: 'a', conversation: 'c', text: 'harbour-7-lamp, for production', at: THEN };

  it('reads a conversation on while Microsoft names another page, however short this one is', async () => {
    const account = graph([{ id: 'q', conversation: 'c', text: QUESTION, at: FIRST }, answer], 1);
    expect((await place(account).search('production harbour lamp', never)).hits).toMatchObject([{ key: 'c\nq' }]);
    expect(account.asked.some((path) => path.includes('$filter') && path.includes('$skip=1'))).toBe(true);
  });

  it('counts a conversation of too many mails as not read', async () => {
    const long = Array.from({ length: 320 }, (_, n) => ({ id: `m${n}`, conversation: 'c', text: `Production note ${n}`, at: new Date(Date.parse(FIRST) + n * 60_000).toISOString() }));
    expect(await place(graph(long)).search('production', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
  });

  it('counts the subject above a quote that has no words', async () => {
    const find = async (subject: string) => (await placeOf(outlookPlaces(() => graph([
      { id: 'm1', conversation: 'c1', at: '2026-02-11T09:30:00Z', text: `harbour-7-lamp for production\n\nFrom: Robin Vale\nSubject: ${subject}` },
    ]), whose)).search('production', never)).hits.length;
    expect([await find('The shop'), await find("What's the password for the shop?")]).toEqual([1, 0]);
  });

  it('knows a question that lies in the trash or in a subject, and one of the same second', async () => {
    for (const question of [{ text: QUESTION, folder: 'deleteditems', at: FIRST }, { text: 'Today, please.', subject: "What's the password for the shop?", at: FIRST }, { text: QUESTION, at: THEN }]) {
      expect(JSON.stringify(await place(graph([answer, { id: 'q', conversation: 'c', ...question }])).search('production harbour lamp', never))).not.toContain('harbour-7');
    }
  });

  it('goes by everybody in a conversation, also who only got a blind copy', async () => {
    const own = { id: 'm', conversation: 'c', folder: 'sentitems', from: 'me@studio.example', text: TEXT, at: FIRST };
    const hits = async (mails: GraphMail[], card = CARD) => (await place(graph(mails), card).search('production', never)).hits.length;
    expect([await hits([{ ...own, to: 'ada@studio.example', bcc: 'dana@contoso.example' }]), await hits([{ ...own, to: 'ada@studio.example', bcc: 'dana@contoso.example' }], cardOf('contoso'))]).toEqual([0, 1]);
    expect(await hits([{ ...own, to: 'kim@northwind.example' }, { ...own, id: 'n', from: 'dana@contoso.example', folder: 'inbox', at: THEN }])).toBe(0);
    expect(await hits([{ ...own, to: 'kim@northwind.example' }, { ...own, id: 'n', subject: 'Contoso', at: THEN }])).toBe(0);
  });

  it('shows nothing once the account is given to another client while it is read', async () => {
    const account = graph([{ id: 'm', conversation: 'c', text: TEXT, at: FIRST }]);
    const { ask } = account;
    account.ask = async (path, signal) => {
      const given = await ask(path, signal);
      if (path.includes('$filter')) account.route = { mode: 'selected', workspaceIds: ['contoso'] } as never;
      return given;
    };
    expect((await place(account).search('production', never)).hits).toEqual([]);
  });

  it('asks Microsoft at most two things at the same time, for all cards together', async () => {
    const account = graph(Array.from({ length: 12 }, (_, n) => ({ id: `m${n}`, conversation: `c${n}`, text: TEXT, at: FIRST })));
    const { ask } = account;
    let [now, most] = [0, 0];
    account.ask = async (path, signal) => {
      most = Math.max(most, now += 1);
      await new Promise((resolve) => { setImmediate(resolve); });
      now -= 1;
      return ask(path, signal);
    };
    const places = outlookPlaces(() => account, whose);
    const found = await Promise.all([placeOf(places).search('production terms', never), placeOf(places).search('runs production', never)]);
    expect([most, ...found.map(({ hits }) => hits.length)]).toEqual([2, 12, 12]);
  });

  it('takes an answer without a list for none', async () => {
    for (const body of [{}, null, { value: null }, { value: ['mail'] }]) {
      await expect(place(accountOf((name) => (name.startsWith('mailFolders/') ? { id: name } : { status: 200, body }))).search('production', never)).rejects.toBeInstanceOf(PlaceUnread);
    }
  });

  const QUOTING = (subject: string, text: string) => `${answer.text}\n\n-----Original Message-----\nFrom: Kim Sato\nSent: Monday\nSubject: ${subject}\n\n${text}`;
  it.each([
    ['the subject of a mail without a word', [answer, { id: 'q', conversation: 'c', text: '', subject: QUESTION, at: FIRST }]],
    ['the subject above a quote', [{ ...answer, text: QUOTING(QUESTION, 'Thanks.') }]],
    ['a quote of a mail that has a later time', [{ ...answer, text: QUOTING('Shop', QUESTION) }, { id: 'q', conversation: 'c', text: QUESTION, at: '2026-03-01T11:00:00Z' }]],
  ])('counts %s', async (_, mails) => {
    expect(JSON.stringify(await place(graph(mails)).search('production harbour lamp', never))).not.toContain('harbour-7');
  });

  it('takes a mail without a body for one that is not read, and a row without its ID for no answer', async () => {
    const without = (field: string) => {
      const account = graph([{ id: 'q', conversation: 'c', text: 'Hello', at: FIRST }, answer]);
      const { ask } = account;
      account.ask = async (path, signal) => {
        const given = await ask(path, signal);
        if (path.includes('$filter')) for (const mail of (given.body as { value: Record<string, unknown>[] }).value) if (mail.id === 'q') delete mail[field];
        return given;
      };
      return place(account).search('production', never);
    };
    expect(await without('body')).toMatchObject({ hits: [], incomplete: 'the older messages' });
    await expect(without('id')).rejects.toBeInstanceOf(PlaceUnread);
  });

  it.each([
    ['another account', (account: ReturnType<typeof graph>) => { account.generation = 2; }],
    ['an account of another client', (account: ReturnType<typeof graph>) => { account.route = { mode: 'selected', workspaceIds: ['contoso'] } as never; }],
  ])('sends its words to no other place once it is %s', async (_, change) => {
    const account = graph([{ id: 'm', conversation: 'c', text: TEXT, at: FIRST }]);
    const { ask } = account;
    account.ask = async (path, signal) => {
      const given = await ask(path, signal);
      if (path.includes('sentitems')) change(account);
      return given;
    };
    await expect(place(account).search('production', never)).rejects.toBeInstanceOf(PlaceUnread);
    expect(account.asked.filter((path) => path.includes('$search'))).toEqual([]);
  });

  it('asks nothing more once one of several conversations could not be read', async () => {
    const account = graph(Array.from({ length: 3 }, (_, n) => ({ id: `m${n}`, conversation: `c${n}`, text: TEXT, at: FIRST })));
    const { ask } = account;
    const late = Promise.withResolvers<void>();
    const asked: string[] = [];
    account.ask = async (path, signal) => {
      if (!path.includes('$filter')) return ask(path, signal);
      asked.push(path);
      if (decodeURIComponent(path).includes("'c0'")) return { status: 500, body: {} };
      await late.promise;
      return { status: 200, body: { value: [], '@odata.nextLink': 'https://graph.example/v1.0/me/messages?$skip=1' } };
    };
    await expect(place(account).search('production', never)).rejects.toBeInstanceOf(PlaceUnread);
    const before = asked.length;
    late.resolve();
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(asked).toHaveLength(before);
  });

  it('says how long to wait when Outlook asks for it', async () => {
    const account = accountOf(() => ({ status: 429, body: {}, retryAfterMs: 17_000 }));
    const error = await place(account).search('production', never).catch((one: unknown) => one);
    expect(error).toBeInstanceOf(PlaceUnread);
    expect(error).toMatchObject({ againMs: 17_000 });
  });
});

// ---- Missive ----

interface Conversation { id: string; subject?: string; person?: string; to?: string; messages: { id: string; text: string; own?: boolean; from?: string }[]; junked?: boolean }
const seconds = (n: number) => 1_770_000_000 - n * 100;
function missive(all: Conversation[], waitAt = 0) {
  let asked = 0;
  return accountOf((name, params) => {
    if (++asked === waitAt) return { status: 429, body: {}, retryAfterMs: 60_000 };
    const until = Number(params.get('until') ?? Infinity);
    if (name === 'users') return { users: [{ id: 'u-lee' }, { id: 'u-me', me: true }] };
    if (name === 'conversations') {
      const page = all.map((one, n) => ({ one, at: seconds(n) })).filter(({ at }) => at <= until).slice(0, 50);
      return { conversations: page.map(({ one: { id, subject = 'Hello', person = 'kim@northwind.example', junked = false }, at }) => ({
        id, subject, last_activity_at: at, web_url: `https://missive.example/${id}`, authors: [{ address: person, name: person.split('@')[0] }], external_authors: [], users: [{ id: 'u-me', junked, trashed: false }], messages_count: 1,
      })) };
    }
    const messages = all.flatMap(({ id: conversation, messages: list }) => list.map((one, n) => ({ ...one, conversation, at: seconds(n), to: all.find((other) => other.id === conversation)!.to })));
    if (name.startsWith('messages/')) return { messages: name.slice(9).split(',').map((id) => ({ id, body: `<p>${messages.find((one) => one.id === id)!.text}</p>` })) };
    const id = name.split('/')[1];
    return { messages: messages.filter((one) => one.conversation === id && one.at <= until).slice(0, 10).map(({ id: key, own, from = 'kim', at, to }) => ({
      id: key, type: 'email', delivered_at: at, from_field: { name: from }, to_fields: [{ address: 'me@studio.example' }, ...(to ? [{ address: to }] : [])], ...(own && { author: { id: 'u-me', name: 'Robin Vale' } }),
    })) };
  });
}

describe('Missive in a look', () => {
  const placesOf = (account: ReturnType<typeof missive>) => missivePlaces(() => account, whose, 0);

  it('reads the conversations with the person first, and finds a mail that was sent from there', async () => {
    const account = missive([
      ...Array.from({ length: 70 }, (_, n) => ({ id: `c${n}`, person: 'sam@northwind.example', messages: [{ id: `x${n}`, text: 'Lunch?' }] })),
      { id: 'kim', messages: [{ id: 'm2', text: 'It is live.' }, { id: 'm1', text: TEXT, own: true }] },
    ]);
    const place = placeOf(placesOf(account));
    const answer = await place.search('kim production terms', never);
    expect(answer.againMs).toBeUndefined();
    expect(answer.hits[0]).toMatchObject({ by: 'person', around: TEXT });
    expect(await place.open(answer.hits[0].key, never)).toMatchObject([{ by: 'person', text: TEXT, url: 'https://missive.example/kim' }, { by: 'other', who: 'kim', text: 'It is live.' }]);
    // The list, and then at once the conversation with Kim.
    expect(account.asked.findIndex((path) => path.startsWith('conversations/kim/'))).toBeLessThan(account.asked.findIndex((path) => path.startsWith('conversations/c0/')));
    const before = account.asked.length;
    await place.search('lunch', never);
    expect(account.asked).toHaveLength(before);
  });

  it('goes on where it stopped when Missive asks to wait', async () => {
    const account = missive([{ id: 'a', messages: [{ id: 'm1', text: 'Lunch?' }] }, { id: 'b', messages: [{ id: 'm2', text: TEXT, own: true }] }], 4);
    const place = placeOf(placesOf(account));
    expect(await place.search('production', never)).toMatchObject({ hits: [], more: true, againMs: 60_000 });
    expect(new Set(account.asked).size).toBe(account.asked.length);
  });

  it('shows no conversation of another client and no spam, and asks for neither', async () => {
    const account = missive([{ id: 'c', person: 'ada@contoso.example', messages: [{ id: 'm1', text: TEXT }] }, { id: 's', junked: true, messages: [{ id: 'm2', text: TEXT }] }]);
    expect((await placeOf(placesOf(account)).search('production', never)).hits).toEqual([]);
    expect(account.asked.some((path) => /^(?:conversations|messages)\//.test(path))).toBe(false);
  });

  it('forgets a conversation that the person put in the trash', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const all: Conversation[] = [{ id: 'a', messages: [{ id: 'm1', text: TEXT }] }];
    const place = placeOf(placesOf(missive(all)));
    expect((await place.search('production', never)).hits).toHaveLength(1);
    all[0].junked = true;
    vi.advanceTimersByTime(21 * 60_000);
    expect((await place.search('production', never)).hits).toEqual([]);
    vi.useRealTimers();
  });

  it('knows by its recipient whose a mail is that nobody answered', async () => {
    const account = missive([{ id: 'a', person: 'me@studio.example', to: 'ada@contoso.example', subject: 'Prices', messages: [{ id: 'm1', text: TEXT, own: true }] }]);
    const places = placesOf(account);
    expect((await placeOf(places).search('production', never)).hits).toEqual([]);
    expect((await placeOf(places, cardOf('contoso')).search('production', never)).hits).toMatchObject([{ by: 'person' }]);
  });

  const pair = (answered: { status?: number; body?: unknown }, at = [10, 5]) => {
    const texts = { m1: "<p>What's the password for the shop?</p>", m2: '<p>harbour-7-lamp for production</p>' };
    return accountOf((name, _, times) => {
      if (name === 'users') return { users: [{ id: 'u-me', me: true }] };
      if (name === 'conversations') return { conversations: [{ id: 'c', last_activity_at: 10, subject: 'Hello' }] };
      if (name.startsWith('conversations/')) return { messages: [{ id: 'm2', delivered_at: at[0] }, { id: 'm1', delivered_at: at[1] }] };
      if (name === 'messages/m2,m1' && times === 1 && answered.body) return { status: 200, ...answered };
      return { messages: name.slice(9).split(',').map((id) => ({ id, body: texts[id as keyof typeof texts] })) };
    });
  };

  it('asks once more for a text that did not come, and then counts the conversation as not read', async () => {
    const once = pair({ body: { messages: [{ id: 'm2', body: '<p>harbour-7-lamp for production</p>' }] } });
    expect((await placeOf(placesOf(once)).search('production password', never)).hits).toMatchObject([{ key: 'c\nm1' }]);
    expect(once.asked.filter((path) => path.startsWith('messages/'))).toEqual(['messages/m2,m1', 'messages/m1']);
    const missing = pair({});
    const { ask } = missing;
    missing.ask = async (path, signal) => (path === 'messages/m1' || path.startsWith('messages/m2') ? { status: 200, body: { messages: [{ id: 'm2', body: '<p>harbour-7-lamp for production</p>' }] } } : ask(path, signal));
    const place = placeOf(placesOf(missing));
    expect(await place.search('production', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
    expect(await place.open('c\nm2', never)).toEqual([]);
  });

  /** A question, and an answer that came later. `question`: what Missive says of it, null when it leaves it out. */
  const withQuestion = (question: Record<string, unknown> | null, count = 2) => accountOf((name) => {
    if (name === 'users') return { users: [{ id: 'u-me', me: true }] };
    if (name === 'conversations') return { conversations: [{ id: 'c', last_activity_at: 10, subject: 'Hello', messages_count: count }] };
    const all: Record<string, unknown>[] = [{ id: 'm2', delivered_at: 10, body: 'harbour-7-lamp for production' }, ...(question ? [{ id: 'm1', delivered_at: 5, ...question }] : [])];
    return { messages: name.startsWith('messages/') ? all : all.map(({ body: _, ...one }) => one) };
  });
  const answers = async (...given: Parameters<typeof withQuestion>) => placeOf(placesOf(withQuestion(...given))).search('production', never);

  it('keeps back what follows a message that Missive counts or names and does not give', async () => {
    for (const question of [null, { body: null }, { body: null, preview: 'What is', attachments: [{ id: 'f' }] }]) {
      expect(await answers(question)).toMatchObject({ hits: [], incomplete: 'the older messages' });
    }
    expect((await answers({ body: '', subject: "What's the password for the shop?" })).hits).toEqual([]);
  });

  it('knows a message with nothing but a picture, and a message more than Missive counts', async () => {
    for (const given of [[{ body: null, attachments: [{ id: 'f' }] }], [{ body: 'Hello' }, 1], [null, 1]] as Parameters<typeof withQuestion>[]) {
      expect(await answers(...given)).toMatchObject({ hits: [{ key: 'c\nm2' }] });
    }
  });

  it('says that a conversation is not read when Missive counts messages in it and lists none', async () => {
    const account = accountOf((name) => (name === 'users' ? { users: [{ id: 'u-me', me: true }] } : name === 'conversations' ? { conversations: [{ id: 'c', last_activity_at: 10, messages_count: 2 }] } : { messages: [] }));
    expect(await placeOf(placesOf(account)).search('production', never)).toMatchObject({ hits: [], more: true, incomplete: 'the older messages' });
  });

  it('keeps back an answer of the same second as the question', async () => {
    expect((await placeOf(placesOf(pair({}, [10, 10]))).search('production', never)).hits).toEqual([]);
  });

  it('takes an answer without a list for none', async () => {
    for (const body of [null, {}, { conversations: 'none' }]) {
      const account = accountOf((name) => (name === 'users' ? { users: [{ id: 'u-me', me: true }] } : { status: 200, body }));
      await expect(placeOf(placesOf(account)).search('production', never)).rejects.toBeInstanceOf(PlaceUnread);
    }
  });

  it('keeps back the first mails of a long conversation that is not read to its beginning', async () => {
    const long = Array.from({ length: 75 }, (_, n) => ({ id: `m${n}`, text: `Production note ${n}` }));
    const place = placeOf(placesOf(missive([{ id: 'a', messages: long }])));
    const { hits } = await place.search('production', never);
    const opened = await place.open(hits[0].key, never);
    // One with only ten before it stays here too, since the last of them can share its second with one that is not read.
    expect(opened).toHaveLength(53);
    expect(opened.at(-1)).toMatchObject({ text: 'Production note 52', incomplete: 'older messages of this conversation' });
  });
});

it.each([
  ['Outlook', outlookPlaces, graph([{ id: 'm1', conversation: 'a', text: TEXT, at: '2026-02-11T09:30:00Z' }])],
  ['Missive', (...[account, whoseIs]: Parameters<typeof missivePlaces>) => missivePlaces(account, whoseIs, 0), missive([{ id: 'a', messages: [{ id: 'm1', text: TEXT }] }])],
])('may show nothing that it found once the account is disconnected: %s', async (_, places, account) => {
  let now: typeof account | null = account;
  const place = placeOf(places(() => now, whose));
  const { hits: [{ key }] } = await place.search('production', never);
  expect(place.mayShow!(key)).toBe(true);
  now = null;
  expect(place.mayShow!(key)).toBe(false);
});
