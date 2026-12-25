/** The file in which WhatsApp for Mac keeps its chats, with made-up ones in it. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** WhatsApp's own folder. macOS lets no other program read it without the person's permission. */
export const whatsappFolder = (home) => path.join(home, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
export const chatsFile = (home) => path.join(whatsappFolder(home), 'ChatStorage.sqlite');

/** What is asked in the two chats. Nobody answered the first one, and Riley answered the second. */
export const OPEN = { chat: 'Sam Example', question: 'Can you send me the invoice today?' };
export const ANSWERED = { chat: 'Northwind launch', question: 'Who brings the posters tomorrow?', answer: '@You I have them in the car.', by: 'Riley Example' };

/** WhatsApp's own notes and IDs, which stand where a name should. Nobody may ever see one. */
const RILEY = { note: '+GIDDu8IGIAE=', linked: '123450000000004' };
const USER = { linked: '123450000000009', phone: '15550100009' };
export const UNREADABLE = [RILEY.note, RILEY.linked, USER.linked];

/** The names of people and the user's own IDs, which WhatsApp keeps in two more files. */
function writeNames(home) {
  execFileSync('sqlite3', [path.join(whatsappFolder(home), 'ContactsV2.sqlite'), `
    CREATE TABLE IF NOT EXISTS ZWAADDRESSBOOKCONTACT (Z_PK INTEGER PRIMARY KEY, ZFULLNAME VARCHAR, ZWHATSAPPID VARCHAR, ZLID VARCHAR);
    INSERT INTO ZWAADDRESSBOOKCONTACT (Z_PK, ZFULLNAME, ZLID) VALUES (9001, '${ANSWERED.by}', '${RILEY.linked}@lid');`]);
  const settings = path.join(whatsappFolder(home), 'Library', 'Preferences', 'group.net.whatsapp.WhatsApp.shared.plist');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  if (!fs.existsSync(settings)) fs.writeFileSync(settings, '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict/></plist>\n');
  for (const [key, id] of [['OwnJabberID', `${USER.phone}@s.whatsapp.net`], ['lid', `${USER.linked}@lid`]]) {
    execFileSync('plutil', ['-replace', key, '-string', id, settings]);
  }
}

/**
 * Puts both chats into it. WhatsApp makes the file when somebody signs in, and nobody does here, so
 * this makes the tables with the columns that are read. Returns whether WhatsApp had made it.
 * With `locked` nobody may read it from its first moment on, as on a Mac whose guards are all there.
 */
export function writeChats(home, { locked = false } = {}) {
  const file = chatsFile(home);
  const itsOwn = fs.existsSync(file);
  const at = itsOwn ? file : `${file}.new`;
  // Its dates count from 2001.
  const now = Math.floor(Date.now() / 1000) - 978_307_200;
  fs.mkdirSync(whatsappFolder(home), { recursive: true });
  execFileSync('sqlite3', [at, `
    CREATE TABLE IF NOT EXISTS ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID VARCHAR, ZPARTNERNAME VARCHAR, ZLASTMESSAGEDATE TIMESTAMP, ZSESSIONTYPE INTEGER);
    CREATE TABLE IF NOT EXISTS ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZTEXT VARCHAR, ZMESSAGEDATE TIMESTAMP, ZMESSAGETYPE INTEGER, ZGROUPMEMBER INTEGER, ZSTANZAID VARCHAR);
    CREATE TABLE IF NOT EXISTS ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID VARCHAR, ZCONTACTNAME VARCHAR, ZFIRSTNAME VARCHAR);
    INSERT INTO ZWAGROUPMEMBER (Z_PK, ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME) VALUES
      (9001, '15550100003@s.whatsapp.net', 'Dana Reyes', 'Dana'), (9002, '${RILEY.linked}@lid', '${RILEY.note}', NULL);
    INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZLASTMESSAGEDATE, ZSESSIONTYPE) VALUES
      (9001, '15550100001@s.whatsapp.net', '${OPEN.chat}', ${now - 30}, 0), (9002, '15550100002-1@g.us', '${ANSWERED.chat}', ${now - 60}, 1);
    INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZTEXT, ZMESSAGEDATE, ZMESSAGETYPE, ZGROUPMEMBER, ZSTANZAID) VALUES
      (9001, 9001, 0, '${OPEN.question}', ${now - 30}, 0, NULL, 'MADEUP1'),
      (9002, 9002, 0, '${ANSWERED.question}', ${now - 600}, 0, 9001, 'MADEUP2'),
      (9003, 9002, 0, '${ANSWERED.answer.replace('@You', `@${USER.linked}`)}', ${now - 60}, 0, 9002, 'MADEUP3');`]);
  writeNames(home);
  if (locked) fs.chmodSync(at, 0);
  if (!itsOwn) fs.renameSync(at, file);
  return itsOwn;
}
