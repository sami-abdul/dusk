/**
 * Puts a WhatsApp with made-up chats on a throwaway Mac, so the way from Connect to the chats can be
 * tried where nobody can scan WhatsApp's code. Dusk then finds the app and its database at the usual
 * places. It refuses on a Mac where WhatsApp has ever been.
 *
 *   node scripts/lib/made-up-whatsapp.mjs [number of chats]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const FIRST = ['Dana', 'Lee', 'Robin', 'Sam', 'Ada', 'Noor', 'Kai', 'Mina', 'Theo', 'Iris', 'Omar', 'Lena', 'Hugo'];
const LAST = ['Reyes', 'Okafor', 'Lindqvist', 'Mori', 'Castell', 'Haddad', 'Novak', 'Byrne', 'Silva', 'Kaur', 'Petrov'];
const GROUPS = ['Launch crew', 'Northwind weekly', 'Studio front desk', 'Sunday football', 'Book club'];
const TEXTS = ['Are we still on for ten?', 'Yes, see you there', 'I sent the file this morning'];

/** Core Data counts seconds from 1 January 2001. */
const seconds = (ms) => ms / 1000 - 978_307_200;

/** Writes the tables Dusk reads, newest chat first: every sixth chat is a group, and a few have no saved name. */
function writeChats(file, count) {
  const db = new DatabaseSync(file);
  db.exec(`BEGIN;
    CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID VARCHAR, ZPARTNERNAME VARCHAR, ZLASTMESSAGEDATE TIMESTAMP, ZSESSIONTYPE INTEGER, ZARCHIVED INTEGER, ZHIDDEN INTEGER, ZREMOVED INTEGER);
    CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZTEXT VARCHAR, ZMESSAGEDATE TIMESTAMP, ZMESSAGETYPE INTEGER, ZGROUPMEMBER INTEGER, ZSTANZAID VARCHAR);
    CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID VARCHAR, ZCONTACTNAME VARCHAR, ZFIRSTNAME VARCHAR);
    CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID VARCHAR, ZPUSHNAME VARCHAR);`);
  const chat = db.prepare('INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, 0, 0, 0)');
  const message = db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, 0, NULL, ?)');
  const ownName = db.prepare('INSERT INTO ZWAPROFILEPUSHNAME VALUES (?, ?, ?)');
  for (let i = 0; i < count; i++) {
    const last = seconds(Date.now() - i * 40 * 60_000 - 120_000);
    const isGroup = i % 6 === 2;
    const isSaved = i % 17 !== 9;
    const id = isGroup ? `1203630000${10_000 + i}@g.us` : `1555${1_000_000 + i}@s.whatsapp.net`;
    const person = `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}`;
    const group = `${GROUPS[((i - 2) / 6) % GROUPS.length]}${i > 30 ? ` ${i}` : ''}`;
    chat.run(i + 1, id, isGroup ? group : isSaved ? person : null, last, isGroup ? 1 : 0);
    if (!isGroup && !isSaved) ownName.run(i + 1, id, FIRST[i % FIRST.length]);
    TEXTS.forEach((text, n) => {
      message.run(i * TEXTS.length + n + 1, i + 1, n === 1 ? 1 : 0, text, last - (TEXTS.length - 1 - n) * 60, `S${i}-${n}`);
    });
  }
  db.exec('COMMIT');
  db.close();
}

/** The app and its database where WhatsApp keeps them for this home folder. */
export function putWhatsApp(home, count, others = []) {
  const container = path.join(home, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
  const app = path.join(home, 'Applications', 'WhatsApp.app');
  const real = [container, app, ...others].find((place) => fs.existsSync(place));
  if (real) throw new Error(`WhatsApp is on this computer already, so nothing was written: ${real}`);
  fs.mkdirSync(container, { recursive: true });
  fs.mkdirSync(app, { recursive: true });
  const file = path.join(container, 'ChatStorage.sqlite');
  writeChats(file, count);
  return file;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const count = Number(process.argv[2] ?? 40);
  try {
    if (!Number.isInteger(count) || count < 0) throw new Error('The number of chats must be a whole number.');
    console.log(`Put ${count} made-up chats in ${putWhatsApp(os.homedir(), count, ['/Applications/WhatsApp.app'])}`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
