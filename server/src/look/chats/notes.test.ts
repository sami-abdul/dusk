import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVaultAdapter } from '../../adapters/vault.js';
import type { RuntimeConfig } from '../../types.js';
import { CARD, cardOf, never, openFirst, placeOf, whose } from '../../__tests__/fixtures/chats.js';
import { notePlaces } from './notes.js';

let vaultDir: string;
const write = (name: string, text: string) => fs.writeFileSync(path.join(vaultDir, 'meetings', name), text);
const chat = (name: string, lines: string[], head = '') => write(name, `---\ntitle: "Kim Sato on WhatsApp"\n${head}---\n\n${lines.join('\n')}\n`);
const place = (card = CARD) => placeOf(notePlaces(createVaultAdapter({ vaultDir, operatorNames: ['Robin Vale'], workspaces: [] } as unknown as RuntimeConfig), whose), card);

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
    const mail = (from: string, text: string) => `---\ntitle: "Mail"\nsource: zoho\n---\n\nSender: ${from}\nTo: Kim Sato <kim@northwind.example>\nSubject: Terms\n\n${text}\n`;
    write('2023-03-01-team-zoho-sent-101500.md', mail('Robin Vale <me@studio.example>', `What runs in production? ${'It is a long story. '.repeat(400)}`));
    write('2023-03-02-team-zoho-inbox-101500.md', mail('Robin Vale <me@studio.example>', 'Pay for production at once.'));
    const { hits } = await place().search('production', never);
    const own = hits.filter(({ by }) => by === 'person');
    expect([hits.length, own.length]).toEqual([2, 1]);
    expect((await place().open(own[0].key, never)).find(({ id }) => id === own[0].key)).toMatchObject({ incomplete: 'the rest of a long message' });
  });

  it('is no place where this computer has no notes', () => {
    const vault = createVaultAdapter({ vaultDir: '' } as RuntimeConfig);
    expect(notePlaces(vault, whose)(CARD)).toEqual([]);
    expect(notePlaces(vault, whose).isConnected!()).toBe(false);
  });
});
