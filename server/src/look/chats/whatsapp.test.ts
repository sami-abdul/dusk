import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWhatsAppMacAdapter, defaultWhatsAppMacPaths } from '../../adapters/whatsapp-mac.js';
import { Store } from '../../db.js';
import type { RuntimeConfig } from '../../types.js';
import { WhatsAppIntake } from '../../whatsapp/intake.js';
import { PlaceUnread } from '../places.js';
import { cleanOf } from '../words.js';
import { CARD, cardOf, never, openFirst, placeOf, whose } from '../../__tests__/fixtures/chats.js';
import { whatsappPlaces } from './whatsapp.js';

const KIM = '15550100001@s.whatsapp.net';
const LEE = '15550100002@s.whatsapp.net';
const CONTOSO = '15550100003-1@g.us';
const TEXT = 'Hi Kim, what runs in production, and on which terms?';

let home: string;
let store: Store;
let intake: WhatsAppIntake;

type Row = [chat: number, own: 0 | 1, text: string | null, type?: number, member?: number];

/** A WhatsApp with these messages, one a minute, the oldest first. */
function write(rows: readonly Row[]): string {
  const { dbPath } = defaultWhatsAppMacPaths(home);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`BEGIN;
    CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID VARCHAR, ZPARTNERNAME VARCHAR, ZLASTMESSAGEDATE TIMESTAMP, ZSESSIONTYPE INTEGER);
    CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZTEXT VARCHAR, ZMESSAGEDATE TIMESTAMP, ZMESSAGETYPE INTEGER, ZGROUPMEMBER INTEGER, ZSTANZAID VARCHAR);
    CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID VARCHAR, ZCONTACTNAME VARCHAR, ZFIRSTNAME VARCHAR);
    INSERT INTO ZWAGROUPMEMBER VALUES (1, '15550100009@s.whatsapp.net', 'Dana Reyes', 'Dana');
    INSERT INTO ZWACHATSESSION VALUES (1, '${KIM}', 'Kim Sato', 790000000, 0), (2, '${LEE}', 'Lee Novak', 790000000, 0), (3, '${CONTOSO}', 'Contoso launch', 790000000, 1);`);
  const message = db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  rows.forEach(([chat, own, text, type = 0, member = null as never], n) => message.run(n + 1, chat, own, text, 780_000_000 + n * 60, type, member, `S${n}`));
  db.exec('COMMIT');
  db.close();
  return dbPath;
}
const choose = (...chatIds: string[]) => store.setMeta('whatsapp_mac_settings', JSON.stringify({ connectedAt: '2026-12-01T08:00:00Z', allChats: false, chatIds }));
const small = (chat: number, count: number): Row[] => Array.from({ length: count }, (_, n) => [chat, (n % 2) as 0 | 1, `Lunch plan ${n}`]);

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'look-wa-'));
  store = new Store(':memory:');
  intake = new WhatsAppIntake(store, { operatorNames: [] } as unknown as RuntimeConfig, createWhatsAppMacAdapter({ platform: 'darwin', paths: defaultWhatsAppMacPaths(home) }));
});
afterEach(() => {
  store.close();
  fs.rmSync(home, { recursive: true, force: true });
});
const place = (card = CARD) => placeOf(whatsappPlaces(intake, whose), card);

describe('WhatsApp in a look', () => {
  it('finds what the person wrote more than 5,000 messages ago, and opens it with ten messages before and after', async () => {
    write([...small(1, 30), [1, 1, TEXT], ...small(1, 5_200)]);
    choose(KIM);
    const { hits, heldBy } = await place().search('production terms', never);
    expect(hits).toMatchObject([{ title: 'Kim Sato', by: 'person', who: null, around: TEXT }]);
    expect(heldBy).toEqual({ production: 1, terms: 1 });
    const opened = await place().open(hits[0].key, never);
    expect(opened).toHaveLength(21);
    expect(opened[10]).toMatchObject({ id: hits[0].key, by: 'person', text: TEXT, title: 'Kim Sato', url: null });
    expect(opened[9]).toMatchObject({ by: 'person', text: 'Lunch plan 29' });
    expect(opened[11]).toMatchObject({ by: 'other', who: 'Kim Sato', text: 'Lunch plan 0' });
  });

  it('searches no chat that the person did not choose, and none that they took out meanwhile', async () => {
    write([[1, 1, TEXT], [2, 0, 'What runs in production?']]);
    choose(LEE);
    expect((await place().search('production', never)).hits).toMatchObject([{ by: 'other', who: 'Lee Novak' }]);
    const [{ key }] = (await place().search('production', never)).hits;
    const now = place();
    choose(KIM);
    expect(await now.open(key, never)).toEqual([]);
    expect((await now.search('production', never)).hits).toMatchObject([{ by: 'person' }]);
    choose();
    expect(whatsappPlaces(intake, whose)(CARD)).toEqual([]);
    expect(whatsappPlaces(intake, whose).isConnected!()).toBe(false);
  });

  it('shows nothing of a chat that the person takes out while it is read', async () => {
    write([[1, 1, TEXT]]);
    choose(KIM);
    const read = intake.around.bind(intake);
    intake.around = async (...given) => {
      const answer = await read(...given);
      choose(LEE);
      return answer;
    };
    expect((await place().search('production', never)).hits).toEqual([]);
    choose(KIM);
    expect(await place().open(`1:${KIM}`, never)).toEqual([]);
  });

  it('keeps back an answer of the same second as the question', async () => {
    const file = write([[1, 1, 'harbour-7-lamp for production'], [1, 0, "What's the password for the shop?"], ...small(1, 30)]);
    const db = new DatabaseSync(file);
    db.exec('UPDATE ZWAMESSAGE SET ZMESSAGEDATE = 780000000 WHERE Z_PK < 3');
    db.close();
    choose(KIM);
    expect((await place().search('production', never)).hits).toEqual([]);
  });

  it('keeps back a message without a time, and counts it for all others', async () => {
    const file = write([[1, 0, "What's the password for the shop?"], ...small(1, 25), [1, 1, 'harbour-7-lamp for production']]);
    choose(KIM);
    const undated = (n: number) => {
      const db = new DatabaseSync(file);
      db.exec(`UPDATE ZWAMESSAGE SET ZMESSAGEDATE = 780000000 + Z_PK * 60; UPDATE ZWAMESSAGE SET ZMESSAGEDATE = NULL WHERE Z_PK = ${n}`);
      db.close();
      return place().search('production', never);
    };
    expect((await undated(10)).hits).toHaveLength(1);
    expect((await undated(1)).hits).toEqual([]);
    expect(await undated(27)).toMatchObject({ hits: [], incomplete: 'the older messages' });
  });

  it.each([['before', 1], ['behind', 33]])('keeps back messages whose second goes on %s what was read around them', async (_, asked) => {
    const file = write([[1, 1, 'Production is up.'], ...small(1, 32), [1, 1, 'Production is down.']]);
    const db = new DatabaseSync(file);
    db.exec(`UPDATE ZWAMESSAGE SET ZMESSAGEDATE = 780000600 WHERE Z_PK BETWEEN 2 AND 33; UPDATE ZWAMESSAGE SET ZMESSAGEDATE = 780000000 WHERE Z_PK = 1;
      UPDATE ZWAMESSAGE SET ZTEXT = 'What''s the password for the shop?' WHERE Z_PK = ${asked === 1 ? 2 : asked}; UPDATE ZWAMESSAGE SET ZMESSAGEDATE = 780009000 WHERE Z_PK = 34;`);
    db.close();
    choose(KIM);
    const opened = await place().open(`${asked === 1 ? 34 : 1}:${KIM}`, never);
    // Ten before the last one share their second with the question, and any of them can be the one that came last.
    expect(opened.map(({ text }) => text)).toEqual(asked === 1 ? [] : ['Production is up.']);
  });

  it('shows a chat of another client on no card but theirs, and nothing on a card of a hidden group', async () => {
    write([[3, 0, 'What runs in production?', 0, 1]]);
    choose(CONTOSO);
    const own = place(cardOf('contoso'));
    const { hits: [hit] } = await own.search('production', never);
    expect(hit).toMatchObject({ title: 'Contoso launch (group)', by: 'other', who: 'Dana Reyes' });
    expect((await place().search('production', never)).hits).toEqual([]);
    expect(await place().open(hit.key, never)).toEqual([]);
    expect(whatsappPlaces(intake, whose)(cardOf('hidden'))).toEqual([]);
  });

  it('keeps back what somebody of another client wrote in a group that names none', async () => {
    const file = write([[3, 0, 'Production is up.', 0, 1], [3, 0, 'Production is down.', 0, 2]]);
    choose(CONTOSO);
    const inGroup = async (name: string) => {
      const db = new DatabaseSync(file);
      db.exec(`UPDATE ZWACHATSESSION SET ZPARTNERNAME = '${name}' WHERE Z_PK = 3; INSERT OR REPLACE INTO ZWAGROUPMEMBER VALUES (2, '15550100010@s.whatsapp.net', 'Lee Contoso', 'Lee')`);
      db.close();
      return (await place().search('production', never)).hits.map(({ who }) => who).toSorted();
    };
    expect(await inGroup('Launch')).toEqual(['Dana Reyes']);
    expect(await inGroup('Northwind launch')).toEqual(['Dana Reyes', 'Lee Contoso']);
  });

  it('shows no code, no password and no answer to a question for one', async () => {
    write([
      [1, 0, '482 913 is your code for Northwind Bank. Production stays up.'], ...small(1, 12),
      [1, 1, "What's the password for the production shop?"], [1, 0, 'harbour-7-lamp for production'], ...small(1, 12),
      [1, 0, 'Sign in to production: https://shop.example/magic-link?token=a81bc81bdeadbeef10'],
    ]);
    choose(KIM);
    const { hits } = await place().search('production', never);
    const opened = (await Promise.all(hits.map(({ key }) => place().open(key, never)))).flat().map(({ text, by }) => cleanOf(text, by));
    const all = JSON.stringify([hits, opened]);
    for (const secret of ['482 913', 'harbour', 'a81bc81b']) expect(all).not.toContain(secret);
    expect(all).toContain('Production stays up.');
  });

  it('looks past what WhatsApp itself wrote for a question for a password', async () => {
    write([[1, 0, "What's the password for the shop?"], [1, 1, 'harbour-7-lamp'], ...small(1, 9), ...Array.from({ length: 9 }, (): Row => [1, 0, 'Kim joined', 6]), [1, 0, null], [1, 0, 'Production is up.']]);
    choose(KIM);
    const opened = await openFirst(place(), 'production');
    expect(opened).toMatchObject([{ text: 'Production is up.' }]);
  });

  it('says that a voice note could not be read', async () => {
    write([[1, 1, TEXT], [1, 0, null, 3]]);
    choose(KIM);
    expect(await openFirst(place(), 'production')).toMatchObject([{ text: TEXT }, { text: '[Voice note]', incomplete: 'a voice note' }]);
  });

  it('is a place that cannot be read where the Mac refuses the file or WhatsApp is gone', async () => {
    const file = write([[1, 1, TEXT]]);
    choose(KIM);
    fs.chmodSync(file, 0);
    const error = await place().search('production', never).catch((one: unknown) => one);
    expect(error).toBeInstanceOf(PlaceUnread);
    expect(error).toMatchObject({ why: 'The chats of WhatsApp could not be read.' });
    fs.rmSync(path.dirname(file), { recursive: true });
    await expect(place().search('production', never)).rejects.toBeInstanceOf(PlaceUnread);
  });
});
