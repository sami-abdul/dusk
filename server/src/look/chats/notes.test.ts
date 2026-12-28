import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVaultAdapter } from '../../adapters/vault.js';
import type { RuntimeConfig } from '../../types.js';
import { CARD, cardOf, never, openFirst, placeOf, whose } from '../../__tests__/fixtures/chats.js';
import { notePlaces } from './notes.js';
import { whoseIs } from './whose.js';

let vaultDir: string;
const write = (name: string, text: string) => fs.writeFileSync(path.join(vaultDir, 'meetings', name), text);
const chat = (name: string, lines: string[], head = '') => write(name, `---\ntitle: "Kim Sato on WhatsApp"\n${head}---\n\n${lines.join('\n')}\n`);
const vault = () => createVaultAdapter({ vaultDir, operatorNames: ['Robin Vale'], workspaces: ['northwind', 'contoso'].map((id) => ({ id, commsFilePatterns: [id] })) } as unknown as RuntimeConfig);
const place = (card = CARD) => placeOf(notePlaces(vault(), whose), card);
const mail = (from: string, text: string, { to = 'Kim Sato <kim@northwind.example>', subject = 'Terms' } = {}) => `---\ntitle: "Mail"\nsource: zoho\n---\n\nSender: ${from}\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`;
/** More than a look reads of one message. */
const LONG = 'It is a long story. '.repeat(20_001);
const said = (at: number, who: string, words: string) => `- 00:${String(Math.floor(at / 60) % 60).padStart(2, '0')}:${String(at % 60).padStart(2, '0')} **${who}:** ${words}`;
const call = (day: string, lines: string[], { title = 'Kickoff', head = '' } = {}) => write(`${day}-kickoff-transcript.md`, `---\ntitle: "${title}"\n${head}---\n\n# ${title}\n\nWhat we agreed on, in short and for later.\n\n## Transcript\n\n${lines.join('\n')}\n`);
const ROBIN = 'Robin Vale <me@studio.example>';

beforeEach(() => {
  vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'look-notes-'));
  fs.mkdirSync(path.join(vaultDir, 'meetings'));
});
afterEach(() => fs.rmSync(vaultDir, { recursive: true, force: true }));

describe('the notes in a look', () => {
  it('finds a message of any age, once, with those of the day before', async () => {
    chat('2023-03-01-kim-sato-whatsapp.md', ['[2023-03-01 09:00:00 +00:00] [id A1] Kim Sato: Where are we?', '[2023-03-01 09:05:00 +00:00] [id A2] Robin Vale: What runs in production?']);
    chat('2023-03-02-kim-sato-whatsapp.md', ['[2023-03-01 09:05:00 +00:00] [id A2] Robin Vale: What runs in production?', '[2023-03-02 09:00:00 +00:00] [id A3] Kim Sato: The old one.']);
    expect((await place().search('production', never)).hits).toMatchObject([{ by: 'person', who: null }]);
    expect((await openFirst(place(), 'production')).map(({ by, text }) => [by, text])).toEqual([['other', 'Where are we?'], ['person', 'What runs in production?'], ['other', 'The old one.']]);
  });

  it('keeps an answer to a question for a password back, also when the question stands in the file of the day before', async () => {
    chat('2023-03-01-kim-sato-whatsapp.md', ["[2023-03-01 09:00:00 +00:00] [id A1] Robin Vale: What's the password for the shop?"]);
    chat('2023-03-02-kim-sato-whatsapp.md', ['[2023-03-02 09:00:00 +00:00] [id A2] Kim Sato: harbour-7-lamp in production']);
    expect((await place().search('production', never)).hits).toEqual([]);
  });

  it('shows no note that is internal, a draft or of another client', async () => {
    const line = ['[2023-03-01 09:00:00 +00:00] [id A1] Kim Sato: What runs in production?'];
    chat('2023-03-01-secret-whatsapp.md', line, 'internal: true\n');
    chat('2023-03-01-contoso-launch-whatsapp.md', line);
    expect((await place().search('production', never)).hits).toEqual([]);
    expect((await place(cardOf('contoso')).search('production', never)).hits).toHaveLength(1);
  });

  it('takes a mail for the person\'s only from what they sent, and says when its end is missing', async () => {
    write('2023-03-01-team-zoho-sent-101500.md', mail(ROBIN, `What runs in production? ${LONG}`));
    write('2023-03-02-team-zoho-inbox-101500.md', mail(ROBIN, 'Pay for production at once.', { subject: 'Prices' }));
    const { hits } = await place().search('production', never);
    const own = hits.filter(({ by }) => by === 'person');
    expect([hits.length, own.length]).toEqual([2, 1]);
    expect((await place().open(own[0].key, never)).find(({ id }) => id === own[0].key)).toMatchObject({ incomplete: 'the rest of a long message' });
  });

  it('keeps back what follows a mail whose end is missing', async () => {
    write('2023-03-01-team-zoho-sent-101500.md', mail(ROBIN, LONG));
    write('2023-03-02-team-zoho-sent-101500.md', mail(ROBIN, 'harbour-7-lamp for production'));
    expect((await place().search('production', never)).hits).toEqual([]);
    chat('2023-03-01-kim-sato-whatsapp.md', [`[2023-03-01 09:00:00 +00:00] [id A1] Robin Vale: ${LONG}`, '[2023-03-01 09:05:00 +00:00] [id A2] Kim Sato: harbour-7-lamp in the shop']);
    expect((await place().search('shop', never)).hits).toEqual([]);
  });

  const [QUESTION, ANSWER] = ["What's the password for the shop?", 'harbour-7-lamp for production'];
  const [SENT, RECEIVED] = ['2026-03-02-team-zoho-sent-101500.md', '2026-03-01-team-zoho-inbox-101500.md'];
  const KIM = 'Kim Sato <kim@northwind.example>';
  const json = (value: unknown) => `~~~json\n${JSON.stringify(value)}\n~~~`;
  const quoting = (text: string) => `${ANSWER}\n\nOn Mon, 2 Mar 2026 at 10:00, ${KIM} wrote:\n> ${text}`;
  const shown = async () => (await place().search('production', never)).hits.length;

  it('counts what the parser of Comms takes out of a mail', async () => {
    for (const [text, hits] of [[quoting(QUESTION), 0], [quoting('Hello'), 1], [json({ htmlContent: `<p>${ANSWER}</p><blockquote>${QUESTION}</blockquote>` }), 0]] as const) {
      write(SENT, mail(ROBIN, text));
      expect(await shown()).toBe(hits);
    }
    write(SENT, mail(ROBIN, `${json({ subject: 'Shop', htmlContent: `<p>${QUESTION}</p>` })}\n\n${json({ subject: 'Shop', htmlContent: `<p>${ANSWER}</p>` })}`));
    expect(await shown()).toBe(0);
  });

  it('counts a mail without a word, and one of which the note has no words', async () => {
    write(SENT, mail(ROBIN, ANSWER, { subject: 'Terms' }));
    expect(await shown()).toBe(1);
    write(RECEIVED, mail(KIM, json({ content: null }), { to: ROBIN, subject: 'Re: Terms' }));
    expect(await place().search('production', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
  });

  it('takes notes of one thread for one conversation, whatever their subjects are', async () => {
    const threaded = (text: string, thread: string) => text.replace('Subject:', `Thread ID: ${thread}\nSubject:`);
    for (const [thread, hits] of [['71234', 0], ['99999', 1]] as const) {
      write(SENT, threaded(mail(ROBIN, ANSWER, { subject: 'Shop launch' }), '71234'));
      write(RECEIVED, threaded(mail(KIM, QUESTION, { to: ROBIN, subject: 'Hours' }), thread));
      expect(await shown()).toBe(hits);
    }
  });

  it('counts the subject of each message of Missive', async () => {
    const messages = (subject: string, own: string) => json({ messages: [
      { id: '1', subject, body: '', delivered_at: 1_770_000_000, from_field: { address: 'kim@northwind.example' } }, { id: '2', subject: own, body: ANSWER, delivered_at: 1_770_000_100, from_field: { address: 'me@studio.example' } },
    ] });
    for (const [subject, own, hits] of [[QUESTION, 'Shop', 0], ['Shop', QUESTION, 0], ['Shop', 'Shop', 1]] as const) {
      write('2026-03-02-shop-missive-101500.md', `---\ntitle: "Shop"\nsource: missive\n---\n\n${messages(subject, own)}\n`);
      expect(await shown()).toBe(hits);
    }
  });

  it.each([
    ['bccAddress', 0], ['toRecipients', 0], ['cc_fields', 0], ['topic', 1], ['total', 1],
  ])('goes by everybody in a field for recipients: %s', async (field, hits) => {
    write(SENT, mail(ROBIN, json({ htmlContent: `<p>${ANSWER}</p>`, [field]: [{ address: 'lee@contoso.example' }] })));
    expect(await shown()).toBe(hits);
  });

  it('keeps back what somebody of another client wrote in a chat that names none, and what answers them', async () => {
    const lines = (text: string) => [`[2026-03-01 09:00:00 +00:00] [id A1] Lee Contoso: ${text}`, `[2026-03-01 09:01:00 +00:00] [id A2] Kim Sato: ${ANSWER}`];
    chat('2026-03-01-shop-whatsapp.md', lines('Production is up.'));
    expect(await shown()).toBe(1);
    chat('2026-03-01-shop-whatsapp.md', lines(QUESTION));
    expect(await shown()).toBe(0);
    fs.rmSync(path.join(vaultDir, 'meetings', '2026-03-01-shop-whatsapp.md'));
    chat('2026-03-01-northwind-shop-whatsapp.md', lines('Production is up.'));
    expect(await shown()).toBe(2);
  });

  it('shows no chat that Comms files under another group, whatever its title says', async () => {
    write('2023-03-01-kim-sato-whatsapp.md', '---\ntitle: "Northwind on WhatsApp"\n---\n\n[2023-03-01 09:00:00 +00:00] [id A1] Kim Sato: Production is up.\n');
    const workspaces = ['northwind', 'whatsapp'].map((id) => ({ id, commsFilePatterns: [id] }));
    const filed = whoseIs({ workspaces } as never, { groupOf: () => (id: string | null) => id, hiddenGroups: () => new Set(), getState: () => ({}) } as never);
    for (const workspace of ['northwind', 'whatsapp']) expect((await placeOf(notePlaces(vault(), filed), cardOf(workspace)).search('production', never)).hits).toEqual([]);
  });

  it('shows a mail under the client that Comms files it under, and under no other one', async () => {
    const today = new Date().toISOString().slice(0, 10);
    write(`${today}-team-zoho-sent-101500.md`, mail(ROBIN, 'The production terms are private.', { to: 'Dana Reyes <dana@contoso.example>' }));
    expect(vault().collectComms().items.map(({ workspace }) => workspace)).toEqual(['contoso']);
    expect((await place().search('production', never)).hits).toEqual([]);
    expect((await place(cardOf('contoso')).search('production', never)).hits).toHaveLength(1);
    // To people of both.
    write(`${today}-team-zoho-sent-111500.md`, mail(ROBIN, 'The production prices are private.', { to: 'Dana Reyes <dana@contoso.example>, Kim Sato <kim@northwind.example>', subject: 'Prices' }));
    for (const card of [CARD, cardOf('contoso')]) expect((await place(card).search('prices', never)).hits).toEqual([]);
  });

  it('counts a question as it was changed since', async () => {
    chat('2023-03-01-kim-sato-whatsapp.md', ['[2023-03-01 09:00:00 +00:00] [id A1] Robin Vale: Where is the shop?', '[2023-03-01 09:05:00 +00:00] [id A2] Kim Sato: harbour-7-lamp in production']);
    chat('2023-03-02-kim-sato-whatsapp.md', ["[2023-03-01 09:00:00 +00:00] [id A1] Robin Vale: What's the password for the shop?"]);
    expect((await place().search('production', never)).hits).toEqual([]);
    chat('2023-03-03-kim-sato-whatsapp.md', ['[2023-03-01 09:00:00 +00:00] [id A1] Robin Vale: Is production up?']);
    expect((await place().search('production', never)).hits).toHaveLength(2);
    expect((await place().search('password', never)).hits).toEqual([]);
  });

  it('finds and opens what is said at the end of a long call', async () => {
    const lines = Array.from({ length: 3_000 }, (_, at) => said(at, at % 2 ? 'Kim Sato' : 'Robin Vale', 'We go on with the plan for spring.'));
    call('2023-03-01', [...lines, said(3_001, 'Kim Sato', 'The old one runs in production.')]);
    const { hits: [hit], ...rest } = await place().search('production', never);
    expect(hit).toMatchObject({ title: 'Kickoff, 2023-03-01', by: 'other', at: null, around: expect.stringContaining('The old one runs in production.') });
    expect(rest).not.toHaveProperty('incomplete');
    const [opened, ...others] = await place().open(hit.key, never);
    expect(others).toEqual([]);
    expect(opened.text.length).toBeGreaterThan(150_000);
    expect(opened.text.endsWith('The old one runs in production.')).toBe(true);
    expect(opened).not.toHaveProperty('incomplete');
  });

  it('reads the middle of a long mail, a long chat message and a long comment', async () => {
    const long = `${'We go on with the plan. '.repeat(1_500)}The old one runs in production. ${'We go on with the plan. '.repeat(1_500)}`;
    write('2023-03-01-team-zoho-sent-101500.md', mail(ROBIN, long));
    chat('2023-03-01-kim-sato-whatsapp.md', [`[2023-03-01 09:00:00 +00:00] [id A1] Kim Sato: ${long}`]);
    write('2023-03-01-kim-missive.md', `---\ntitle: "Kim"\n---\n\n~~~json\n${JSON.stringify({ comments: [{ id: 'c1', body: long, created_at: 1_677_661_200, author: { name: 'Lee Novak' } }] })}\n~~~\n`);
    const { hits } = await place().search('production', never);
    expect(hits.map(({ around }) => around.includes('The old one runs in production.'))).toEqual([true, true, true]);
  });

  it('puts two calls in the order of their days and says each day once', async () => {
    call('2023-03-02', [said(1, 'Kim Sato', 'The new one runs in production.')], { title: 'Kickoff on 2 March 2023 with Kim' });
    call('2023-03-10', [said(1, 'Kim Sato', 'The newest one runs in production.')], { title: 'Kickoff of 2023-03-10' });
    call('2023-03-01', [said(1, 'Kim Sato', 'The old one runs in production.')], { title: 'Plan for 2023-04-01' });
    expect((await place().search('production', never)).hits.map(({ title, at }) => [title, at])).toEqual([
      ['Kickoff of 2023-03-10', null], ['Kickoff on 2 March 2023 with Kim', null], ['Plan for 2023-04-01, 2023-03-01', null],
    ]);
  });

  it('takes the day of a call from its head where the name of the file has none, and makes none up', async () => {
    const text = (head: string) => `---\ntitle: "Kickoff"\n${head}---\n\nThe old one runs in production.\n`;
    write('one-transcript.md', text('date: 2023-03-01\n'));
    write('two-transcript.md', text(''));
    expect((await place().search('production', never)).hits.map(({ title }) => title)).toEqual(['Kickoff, 2023-03-01', 'Kickoff']);
  });

  it('keeps back what is said in a call after a question for a password', async () => {
    const rest = Array.from({ length: 10 }, (_, at) => said(at + 3, 'Kim Sato', 'We go on with the plan.'));
    call('2023-03-01', [said(0, 'Kim Sato', 'It runs in production.'), said(1, 'Robin Vale', "What's the password for production?"), said(2, 'Kim Sato', 'harbour lamp seven'), ...rest, said(20, 'Robin Vale', 'Then production is done.')]);
    const { hits } = await place().search('production lamp', never);
    expect(JSON.stringify(hits)).not.toMatch(/harbour|seven/);
    const [{ text }] = await place().open(hits[0].key, never);
    expect(text).not.toMatch(/harbour|lamp|seven/);
    expect(text).toContain('It runs in production.');
    expect(text).toContain('Then production is done.');
    expect((await place().search('harbour', never)).hits.map(({ around }) => around).join()).not.toContain('harbour');
  });

  it('keeps back a word that can be a password near a line of a call that speaks of one', async () => {
    call('2023-03-01', [said(1, 'Kim Sato', 'It runs in production.'), said(2, 'Robin Vale', 'The password was new.'), said(3, 'Kim Sato', 'Yes, harbour7lamp it was.')]);
    const [{ text }] = await openFirst(place(), 'production');
    expect(text).toContain('it was.');
    expect(text).not.toContain('harbour7lamp');
  });

  it('knows such a question when a transcript breaks it into lines', async () => {
    const cut = (at: number, words: string) => `[00:00:0${at}.000 - 00:00:0${at + 1}.000] ${words}`;
    call('2023-03-01', [cut(1, 'It runs in production. Can you give me'), cut(2, 'the password'), cut(3, 'for the shop?'), cut(4, 'harbour lamp seven')]);
    const [{ text }] = await openFirst(place(), 'production');
    expect(text).toContain('the password');
    expect(text).not.toMatch(/harbour|lamp|seven/);
  });

  it('says when the end of a call is missing', async () => {
    call('2023-03-01', [said(1, 'Kim Sato', 'It runs in production.'), LONG]);
    expect((await openFirst(place(), 'production'))[0]).toMatchObject({ incomplete: 'the rest of a long message' });
  });

  it('leaves to Comms what Comms shows of long notes', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const long = 'We go on with the plan. '.repeat(3_000);
    call(today, [long]);
    write(`${today}-review-call-1.md`, `---\ntitle: "Review"\n---\n\n${long}\n`);
    write(`${today}-team-zoho-inbox-101500.md`, mail('Kim Sato <kim@northwind.example>', long));
    write(`${today}-kim-missive.md`, `---\ntitle: "Kim"\n---\n\n${long}\n`);
    chat(`${today}-kim-sato-whatsapp.md`, [`[${today} 00:00:01 +00:00] [id A1] Kim Sato: ${long}`]);
    const notes = vault();
    const before = notes.collectComms();
    await notes.talks(never);
    expect(notes.collectComms()).toEqual(before);
    const shown = Object.fromEntries(before.items.map(({ sourceFile, messages }) => [sourceFile!.slice(11), messages!.map(({ text, truncated }) => [text, truncated])]));
    expect(shown).toEqual({
      'kickoff-transcript.md': [['What we agreed on, in short and for later.', undefined]],
      'review-call-1.md': [[long.slice(0, 4_000), undefined]],
      'team-zoho-inbox-101500.md': [[`Sender: Kim Sato <kim@northwind.example>\nTo: Kim Sato <kim@northwind.example>\nSubject: Terms\n${long}`.slice(0, 4_000), true]],
      'kim-missive.md': [[long.slice(0, 2_400), undefined]],
      'kim-sato-whatsapp.md': [[long.slice(0, 4_000), true]],
    });
  });

  it('is no place where this computer has no notes', () => {
    const none = createVaultAdapter({ vaultDir: '' } as RuntimeConfig);
    expect(notePlaces(none, whose)(CARD)).toEqual([]);
    expect(notePlaces(none, whose).isConnected!()).toBe(false);
  });
});
