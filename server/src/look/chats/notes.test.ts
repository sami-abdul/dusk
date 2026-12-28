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
    write('2023-03-01-team-zoho-sent-101500.md', mail(ROBIN, `What runs in production? ${'It is a long story. '.repeat(400)}`));
    write('2023-03-02-team-zoho-inbox-101500.md', mail(ROBIN, 'Pay for production at once.', { subject: 'Prices' }));
    const { hits } = await place().search('production', never);
    const own = hits.filter(({ by }) => by === 'person');
    expect([hits.length, own.length]).toEqual([2, 1]);
    expect((await place().open(own[0].key, never)).find(({ id }) => id === own[0].key)).toMatchObject({ incomplete: 'the rest of a long message' });
  });

  it('keeps back what follows a mail whose end is missing', async () => {
    write('2023-03-01-team-zoho-sent-101500.md', mail(ROBIN, 'It is a long story. '.repeat(400)));
    write('2023-03-02-team-zoho-sent-101500.md', mail(ROBIN, 'harbour-7-lamp for production'));
    expect((await place().search('production', never)).hits).toEqual([]);
    chat('2023-03-01-kim-sato-whatsapp.md', [`[2023-03-01 09:00:00 +00:00] [id A1] Robin Vale: ${'It is a long story. '.repeat(400)}`, '[2023-03-01 09:05:00 +00:00] [id A2] Kim Sato: harbour-7-lamp in the shop']);
    expect((await place().search('shop', never)).hits).toEqual([]);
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

  it('is no place where this computer has no notes', () => {
    const none = createVaultAdapter({ vaultDir: '' } as RuntimeConfig);
    expect(notePlaces(none, whose)(CARD)).toEqual([]);
    expect(notePlaces(none, whose).isConnected!()).toBe(false);
  });
});
