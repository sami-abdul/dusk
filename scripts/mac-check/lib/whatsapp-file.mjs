/** The file in which WhatsApp for Mac keeps its chats, with made-up ones in it. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** WhatsApp's own folder. macOS lets no other program read it without the person's permission. */
export const whatsappFolder = (home) => path.join(home, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
export const chatsFile = (home) => path.join(whatsappFolder(home), 'ChatStorage.sqlite');

/** What is asked in the two chats. Nobody answered the first one, and Riley answered the second. */
export const OPEN = { chat: 'Sam Example', question: 'Can you send me the invoice today?' };
export const ANSWERED = { chat: 'Northwind launch', question: 'Who brings the posters tomorrow?', answer: 'I have them in the car.' };

/**
 * Puts both chats into it. WhatsApp makes the file when somebody signs in, and nobody does here, so
 * this makes the tables with the columns that are read. Returns whether WhatsApp had made it.
 */
export function writeChats(home) {
  const file = chatsFile(home);
  const itsOwn = fs.existsSync(file);
  // Its dates count from 2001.
  const now = Math.floor(Date.now() / 1000) - 978_307_200;
  fs.mkdirSync(whatsappFolder(home), { recursive: true });
  execFileSync('sqlite3', [file, `
    CREATE TABLE IF NOT EXISTS ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID VARCHAR, ZPARTNERNAME VARCHAR, ZLASTMESSAGEDATE TIMESTAMP, ZSESSIONTYPE INTEGER);
    CREATE TABLE IF NOT EXISTS ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZTEXT VARCHAR, ZMESSAGEDATE TIMESTAMP, ZMESSAGETYPE INTEGER, ZGROUPMEMBER INTEGER, ZSTANZAID VARCHAR);
    CREATE TABLE IF NOT EXISTS ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID VARCHAR, ZCONTACTNAME VARCHAR, ZFIRSTNAME VARCHAR);
    INSERT INTO ZWAGROUPMEMBER (Z_PK, ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME) VALUES
      (9001, '15550100003@s.whatsapp.net', 'Dana Reyes', 'Dana'), (9002, '15550100004@s.whatsapp.net', 'Riley Example', 'Riley');
    INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZLASTMESSAGEDATE, ZSESSIONTYPE) VALUES
      (9001, '15550100001@s.whatsapp.net', '${OPEN.chat}', ${now - 30}, 0), (9002, '15550100002-1@g.us', '${ANSWERED.chat}', ${now - 60}, 1);
    INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZTEXT, ZMESSAGEDATE, ZMESSAGETYPE, ZGROUPMEMBER, ZSTANZAID) VALUES
      (9001, 9001, 0, '${OPEN.question}', ${now - 30}, 0, NULL, 'MADEUP1'),
      (9002, 9002, 0, '${ANSWERED.question}', ${now - 600}, 0, 9001, 'MADEUP2'),
      (9003, 9002, 0, '${ANSWERED.answer}', ${now - 60}, 0, 9002, 'MADEUP3');`]);
  return itsOwn;
}
