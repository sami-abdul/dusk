/**
 * Says how WhatsApp on this Mac keeps the names of people in groups, for when a name comes out wrong.
 *
 *   node scripts/whatsapp-names-check.mjs
 *
 * It reads and changes nothing. What it prints are the names of tables and columns, and counts. It never
 * prints a name, a phone number, an ID or a word of a message.
 *
 * macOS gives the right to read WhatsApp's folder to a program. The service has it, a terminal often does
 * not. So the reading is done by launchd, with the same Node.js that the service runs with.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const FOLDER = path.join(HOME, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
const SERVICE = path.join(HOME, 'Library', 'LaunchAgents', 'command-inbox.plist');
const END = '-- end --';
const REFUSED = 'macOS did not let it read the folder of WhatsApp.';
const DAYS = 7;
const PER_CHAT = 40;

const clean = (value) => String(value).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();

/** The fields of a protobuf message, or null when these bytes are none. */
function fieldsOf(bytes) {
  const fields = [];
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (at >= bytes.length) return null;
      const byte = bytes[at++];
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
    return null;
  };
  while (at < bytes.length) {
    const tag = varint();
    if (tag === null || tag >> 3n === 0n || tag >> 3n > 200n) return null;
    const field = Number(tag >> 3n);
    const type = Number(tag & 7n);
    if (type === 0) {
      const value = varint();
      if (value === null) return null;
      fields.push(`${field}:${value > 1_300_000_000n && value < 2_300_000_000n ? 'time' : value < 10n ? value : 'number'}`);
    } else if (type === 1 || type === 5) {
      at += type === 1 ? 8 : 4;
      if (at > bytes.length) return null;
      fields.push(`${field}:fixed`);
    } else if (type === 2) {
      const length = varint();
      if (length === null || BigInt(at) + length > BigInt(bytes.length)) return null;
      at += Number(length);
      fields.push(`${field}:${length === 0n ? 'empty' : 'text'}`);
    } else return null;
  }
  return fields.length > 0 ? fields : null;
}

/** What kind of value this is, never the value. */
function shape(value) {
  if (value === null || value === undefined) return 'nothing';
  if (value instanceof Uint8Array) return 'bytes';
  if (typeof value !== 'string') return 'a figure';
  const text = clean(value);
  if (!text) return 'empty';
  if (/^\d+([:.]\d+)*@lid$/.test(text)) return 'linked ID';
  if (/^\d+([:.]\d+)*@s\.whatsapp\.net$/.test(text)) return 'phone ID';
  if (/^[\d-]+@g\.us$/.test(text)) return 'group ID';
  if (/^\S+@[a-z.]+$/i.test(text)) return 'other ID';
  if (/^\+?[\d\s().\u2010-\u2015-]+$/.test(text)) {
    const digits = text.replace(/\D/g, '').length;
    return digits > 13 ? 'long number' : digits > 5 ? 'phone number' : 'short number';
  }
  const coded = /^(\+?)([A-Za-z0-9+/_-]+={0,2})$/.exec(text);
  if (coded) {
    const fields = fieldsOf(Buffer.from(coded[2], 'base64'));
    if (fields && (coded[1] || coded[2].endsWith('=') || fields.some((one) => one.endsWith('time')))) {
      return `code ${coded[1]}{${fields.join(' ')}}`;
    }
    if (coded[1] || coded[2].endsWith('=')) return `other code ${coded[1]}of ${coded[2].length}`;
  }
  return /\p{L}/u.test(text) ? 'words' : 'signs';
}

/** `words 5, nothing 2`, the most frequent first. */
function counted(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([name, count]) => `${name} ${count}`).join(', ') || 'none';
}

const user = (id) => /^(\d+)/.exec(clean(id ?? ''))?.[1] ?? '';

async function read(say) {
  const { DatabaseSync } = await import('node:sqlite');
  const open = (file) => new DatabaseSync(file, { readOnly: true, timeout: 3000 });
  const rowsOf = (db, sql, ...values) => {
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all(...values);
  };
  const tablesOf = (db) => new Map(rowsOf(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map(({ name }) => [name, rowsOf(db, `PRAGMA table_info("${name}")`).map((column) => column.name)]));

  // The first open tells whether macOS allows it.
  const files = fs.readdirSync(FOLDER).filter((name) => /^[A-Za-z0-9_]+\.(sqlite|db)$/.test(name)).sort();
  fs.closeSync(fs.openSync(path.join(FOLDER, 'ChatStorage.sqlite'), 'r'));
  say(`Node.js ${process.version}, macOS ${spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout?.trim()}`);
  say(`Files: ${files.join(', ')}`);

  const db = open(path.join(FOLDER, 'ChatStorage.sqlite'));
  const tables = tablesOf(db);
  const has = (table, column) => tables.get(table)?.includes(column) ?? false;
  say('', '# ChatStorage.sqlite', `Tables: ${[...tables.keys()].join(', ')}`);
  for (const table of ['ZWACHATSESSION', 'ZWAMESSAGE', 'ZWAGROUPMEMBER', 'ZWAPROFILEPUSHNAME', 'ZWAGROUPINFO', 'ZWAMEDIAITEM', 'ZWAMESSAGEINFO']) {
    if (tables.has(table)) say(`${table}: ${tables.get(table).join(' ')}`);
  }

  // The chats that the person chose, as the settings say it.
  let chosen = null;
  try {
    const folder = execFileSync('/usr/bin/plutil', ['-extract', 'WorkingDirectory', 'raw', '-o', '-', SERVICE], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const own = open(path.join(folder, 'data', 'command-inbox.sqlite'));
    const settings = JSON.parse(rowsOf(own, "SELECT value FROM kv_meta WHERE key = 'whatsapp_mac_settings'")[0].value);
    own.close();
    chosen = settings.allChats ? null : new Set(settings.chatIds);
    say('', `Chosen: ${settings.allChats ? 'all chats' : `${settings.chatIds.length} chats`}`);
  } catch (err) {
    say('', `The choice of chats could not be read (${err.code ?? err.name}), so this is about all chats of the last ${DAYS} days.`);
  }
  const since = Date.now() / 1000 - 978_307_200 - DAYS * 86_400;
  const chats = rowsOf(db, 'SELECT Z_PK AS pk, ZCONTACTJID AS id, ZPARTNERNAME AS name, ZSESSIONTYPE AS type, ZLASTMESSAGEDATE AS last FROM ZWACHATSESSION');
  const isGroup = (chat) => clean(chat.id ?? '').endsWith('@g.us');
  const people = chats.filter((chat) => !isGroup(chat));
  const groups = chats.filter((chat) => isGroup(chat) && (!chosen || chosen.has(clean(chat.id))) && Number(chat.last ?? 0) >= since);
  say(`All chats with one person: ${people.length}. Their IDs: ${counted(people.map((chat) => shape(chat.id)))}. ZPARTNERNAME: ${counted(people.map((chat) => shape(chat.name)))}`);
  say(`Groups looked at: ${groups.length}. ZPARTNERNAME: ${counted(groups.map((chat) => shape(chat.name)))}`);

  // Who wrote and who is mentioned in the messages that are shown.
  const members = new Map();
  const texts = [];
  const byGroup = new Map();
  const optional = ['ZCONTACTNAME', 'ZFIRSTNAME'].filter((column) => has('ZWAGROUPMEMBER', column));
  for (const { pk } of groups) {
    const all = rowsOf(db, `SELECT Z_PK AS pk, ZMEMBERJID AS id${optional.map((column) => `, ${column}`).join('')} FROM ZWAGROUPMEMBER WHERE ZCHATSESSION = ?`, pk);
    byGroup.set(pk, all);
    for (const one of all) members.set(one.pk, one);
    texts.push(...rowsOf(db, `SELECT ZTEXT AS text, ZISFROMME AS mine, ZGROUPMEMBER AS member, ZCHATSESSION AS chat${has('ZWAMESSAGE', 'ZFROMJID') ? ', ZFROMJID AS fromId' : ''}${has('ZWAMESSAGE', 'ZPUSHNAME') ? ', ZPUSHNAME AS push' : ''} FROM ZWAMESSAGE WHERE ZCHATSESSION = ? ORDER BY ZMESSAGEDATE DESC LIMIT ${PER_CHAT}`, pk));
  }
  const wrote = texts.filter((message) => !Number(message.mine));
  say(`Messages: ${texts.length}, ${wrote.length} by others: ${wrote.filter((one) => members.has(one.member)).length} with a member, ${wrote.filter((one) => !one.member).length} without.`);
  if (has('ZWAMESSAGE', 'ZPUSHNAME')) say(`ZWAMESSAGE.ZPUSHNAME there: ${counted(wrote.map((one) => shape(one.push)))}`);

  /** Every column of the three files by the digits at the start of its values, to find a person by an ID. */
  const sources = [];
  const scan = (label, from, only) => {
    for (const [table, columns] of tablesOf(from)) {
      if ((only && !only.includes(table)) || /^(sqlite_|Z_)/.test(table)) continue;
      const rows = rowsOf(from, `SELECT * FROM "${table}" LIMIT 60000`);
      sources.push({ label: `${label}${table}`, columns, rows });
    }
  };
  scan('', db, ['ZWACHATSESSION', 'ZWAPROFILEPUSHNAME']);
  for (const name of files) {
    if (!/contact|lid/i.test(name)) continue;
    try {
      const other = open(path.join(FOLDER, name));
      say('', `# ${name}`);
      for (const [table, columns] of tablesOf(other)) say(`${table}: ${columns.join(' ')}`);
      scan(`${name} `, other);
      other.close();
    } catch (err) {
      say(`# ${name} could not be read: ${err.code ?? err.name}`);
    }
  }
  say('', '# What the columns hold, in all rows');
  for (const { label, columns, rows } of sources) {
    say(`${label}: ${rows.length} rows`);
    for (const column of columns) {
      const shapes = rows.map((row) => shape(row[column]));
      if (shapes.some((one) => !['nothing', 'a figure'].includes(one))) say(`  ${column}: ${counted(shapes)}`);
    }
  }

  // An ID of one kind leads to the other, wherever both stand in one row.
  const LINKED = /^\d+([:.]\d+)*@lid$/;
  const PHONE = /^\d+([:.]\d+)*@s\.whatsapp\.net$/;
  /** The digits of an ID or a phone number, with or without what stands behind it. */
  const digitsIn = (value) => {
    if (typeof value === 'bigint') return value > 999_999_999n ? String(value) : '';
    const text = typeof value === 'string' ? clean(value) : '';
    if (!/^\+?[\d\s().\u2010-\u2015-]+([:.]\d+)?(@[a-z.]+)?$/.test(text)) return '';
    const digits = text.split(/[@:]/)[0].replace(/\D/g, '');
    return digits.length > 5 ? digits : '';
  };
  const other = new Map();
  for (const { columns, rows } of sources) {
    for (const row of rows) {
      const digits = (kind, name) => {
        const column = columns.find((one) => kind.test(clean(row[one] ?? '')) && digitsIn(row[one])) ?? columns.find((one) => name.test(one) && !/@/.test(clean(row[one] ?? '')) && digitsIn(row[one]));
        return column ? digitsIn(row[column]) : '';
      };
      const linked = digits(LINKED, /LID/);
      const phone = digits(PHONE, /PHONE|WHATSAPPID|JID/);
      if (linked && phone && linked !== phone) {
        other.set(linked, phone);
        other.set(phone, linked);
      }
    }
  }
  say(`Pairs of a linked ID and a phone number in one row: ${Math.ceil(other.size / 2)}`);

  const about = (title, wanted) => {
    say('', `# ${title}: ${wanted.length}`);
    if (wanted.length === 0) return;
    const same = [];
    say(`IDs: ${counted(wanted.map((one) => shape(one.id)))}`);
    for (const column of optional) say(`ZWAGROUPMEMBER.${column}: ${counted(wanted.map((one) => shape(one[column])))}`);
    for (const { label, columns, rows } of sources) {
      for (const column of columns) {
        const at = new Map();
        for (const row of rows) if (digitsIn(row[column])) at.set(digitsIn(row[column]), row);
        if (at.size === 0) continue;
        const direct = wanted.map((one) => at.get(user(one.id)));
        const round = wanted.map((one, i) => (direct[i] ? undefined : at.get(other.get(user(one.id)) ?? '-')));
        for (const [way, found] of [['by the ID', direct.filter(Boolean)], ['by the other ID', round.filter(Boolean)]]) {
          if (found.length === 0) continue;
          say(`${label}.${column} has ${found.length} ${way}. In those rows:`);
          for (const name of columns) {
            if (name === column) continue;
            const shapes = found.map((row) => shape(row[name]));
            if (shapes.some((one) => !['nothing', 'a figure', 'bytes'].includes(one))) say(`    ${name}: ${counted(shapes)}`);
          }
        }
        // Whether the name in the group is the saved one or the one that the person gave themself.
        for (const name of columns) {
          const equal = wanted.filter((one, i) => {
            const row = direct[i] ?? round[i];
            const there = row && typeof row[name] === 'string' ? clean(row[name]) : '';
            return shape(there) === 'words' && there === clean(one.ZCONTACTNAME ?? '').replace(/^~\s*/, '');
          }).length;
          if (equal > 0 && name !== column) same.push(`${label}.${name} by ${column} ${equal}`);
        }
      }
    }
    if (same.length > 0) say(`ZCONTACTNAME has the same words as: ${same.join(', ')}`);
  };
  const senders = [...new Set(wrote.map((one) => one.member).filter((pk) => members.has(pk)))].map((pk) => members.get(pk));
  about('People who wrote in these groups', senders);
  about('Of them, with a code for a name', senders.filter((one) => optional.some((column) => /code/.test(shape(one[column])))));

  let known = 0;
  const strange = [];
  const mentioned = new Map();
  for (const { text, chat } of texts) {
    for (const [, digits] of (typeof text === 'string' ? text : '').matchAll(/@\u2068?\+?(\d{6,20})/g)) {
      const member = byGroup.get(chat).find((one) => user(one.id) === digits || other.get(user(one.id)) === digits);
      if (member) {
        known++;
        mentioned.set(member.pk, member);
      } else strange.push(digits);
    }
  }
  say('', `# Mentions with digits: ${known + strange.length}`, `Of a member of the group: ${known}. Of nobody in it: ${strange.length}, with ${counted(strange.map((digits) => `${digits.length} digits`))}`);
  const mine = texts.filter((one) => Number(one.mine));
  say(`Messages of this person: ${mine.length}. ZFROMJID there: ${counted(mine.map((one) => shape(one.fromId)))}. ZGROUPMEMBER there: ${counted(mine.map((one) => (one.member ? 'yes' : 'no')))}`);
  about('People who are mentioned', [...mentioned.values()]);

  // Which of the IDs is the person's own.
  say('', '# The own ID');
  const preferences = path.join(FOLDER, 'Library', 'Preferences', 'group.net.whatsapp.WhatsApp.shared.plist');
  try {
    const found = JSON.parse(execFileSync('/usr/bin/python3', ['-c', `
import json, plistlib, sys
flat = {}
def walk(value, at):
    if isinstance(value, dict):
        for key, one in value.items(): walk(one, at + [str(key)])
    elif isinstance(value, (str, bytes)): flat['/'.join(at)] = value if isinstance(value, str) else ''
walk(plistlib.load(open(sys.argv[1], 'rb')), [])
print(json.dumps(flat))`, preferences], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
    const keys = Object.keys(found).filter((key) => /own|jid|jabber|lid\b|user.?name|phone/i.test(key) && !/\d{4}|@/.test(key));
    say(...(keys.length > 0 ? keys.slice(0, 40).map((key) => `${key}: ${shape(found[key])}`) : ['No such key.']));
    const own = new Set(Object.values(found).map(clean).filter((value) => LINKED.test(value) || PHONE.test(value)).map(user));
    const all = [...byGroup.values()];
    say(`Groups that have one of these IDs as a member: ${all.filter((list) => list.some((one) => own.has(user(one.id)))).length} of ${all.length}`);
    say(`Mentions of one of these IDs: ${texts.flatMap(({ text }) => [...(typeof text === 'string' ? text : '').matchAll(/@\u2068?\+?(\d{6,20})/g)]).filter(([, digits]) => own.has(digits)).length}`);
  } catch (err) {
    say(`The settings of WhatsApp could not be read: ${err.code ?? err.name}`);
  }
  db.close();
}

/** Reads and keeps what is to be said, with the reason when it stops. */
async function report() {
  const lines = [];
  try {
    await read((...more) => lines.push(...more));
  } catch (err) {
    lines.push(['EPERM', 'EACCES'].includes(err.code) ? REFUSED : `It stopped: ${err.code ?? err.name}${err.errcode ? ` ${err.errcode}` : ''} in line ${/check[^:]*\.mjs:(\d+)/.exec(err.stack ?? '')?.[1] ?? '?'}`);
  }
  return lines.join('\n');
}

/** The same program again, started by launchd as the service is, so that it may read what the service may. */
async function reportAsService() {
  let node;
  try {
    node = execFileSync('/usr/bin/plutil', ['-extract', 'ProgramArguments.0', 'raw', '-o', '-', SERVICE], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // Without a service there is no other program that may read it.
    return '';
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsapp-names-'));
  const label = `whatsapp-names-check-${process.pid}`;
  const domain = `gui/${process.getuid()}`;
  const answer = path.join(folder, 'answer.txt');
  const plist = path.join(folder, `${label}.plist`);
  const text = (value) => `<string>${value.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</string>`;
  try {
    const script = path.join(folder, 'whatsapp-names-check.mjs');
    fs.copyFileSync(fileURLToPath(import.meta.url), script);
    fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${text(label)}
<key>ProgramArguments</key><array>${text(node)}${text(script)}${text('--into')}${text(answer)}</array>
<key>RunAtLoad</key><true/>
<key>StandardErrorPath</key>${text(path.join(folder, 'errors.txt'))}
</dict></plist>`);
    execFileSync('/bin/launchctl', ['bootstrap', domain, plist], { stdio: 'ignore' });
    for (let waited = 0; waited < 90_000; waited += 250) {
      const said = fs.existsSync(answer) ? fs.readFileSync(answer, 'utf8') : '';
      if (said.endsWith(END)) return said.slice(0, -END.length).trim();
      if (waited === 5000) console.log('It reads. If macOS shows a question about data of other apps, press Allow.');
      await new Promise((done) => setTimeout(done, 250));
    }
    return '';
  } catch {
    return '';
  } finally {
    spawnSync('/bin/launchctl', ['bootout', `${domain}/${label}`], { stdio: 'ignore' });
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

const into = process.argv.indexOf('--into');
if (into > 0) {
  fs.writeFileSync(process.argv[into + 1], `${await report()}\n${END}`);
} else {
  let said = await reportAsService();
  if (!said || said === REFUSED) said = await report();
  if (said === REFUSED) {
    console.log('macOS does not let this Terminal read the folder of WhatsApp: open System Settings, Privacy & Security, Full Disk Access, switch Terminal on, and run the same line again.');
    process.exitCode = 1;
  } else {
    console.log(said);
    spawnSync('/usr/bin/pbcopy', { input: said });
    console.log('\nThis has no name, number, ID or message in it. It is on your clipboard now, ready to paste.');
  }
}
