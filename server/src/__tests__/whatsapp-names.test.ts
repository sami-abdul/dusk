import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCommsRow } from '@dusk/shared/comms-people';
import { createWhatsAppMacAdapter, defaultWhatsAppMacPaths, type WhatsAppMacOptions, type WhatsAppMacPaths } from '../adapters/whatsapp-mac.js';
import { extractLastMessages, isClosingAcknowledgment, isTeammate } from '../collectors/comms.js';
import { loadConfig } from '../config.js';
import { commsEventKey, Store } from '../db.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import { WhatsAppIntake } from '../whatsapp/intake.js';
import { isWhatsAppCode, speaksTo, whatsappName } from '../whatsapp/names.js';

/** Everything here is made up: the codes, the IDs, the numbers and the people. No real WhatsApp file is read. */

const NOW = Date.parse('2026-12-20T12:00:00Z');
const DAY_MS = 24 * 3600_000;
const coreData = (ms: number) => ms / 1000 - 978_307_200;

const CODE = '+GIDDu8IGIAE=';
const LONG_CODE = '+CgAQgPCdxwYYgMO7wgYgAQ==';
const linked = (end: number) => `12345000000${String(end).padStart(4, '0')}`;
const phone = (end: number) => `1555010${String(end).padStart(4, '0')}`;
const LID = '@lid';
const PHONE = '@s.whatsapp.net';
/** The user has number 9, by both IDs. */
const USER = { linked: linked(9), phone: phone(9) };
const GROUP = '120363000000000001@g.us';

type Value = string | number | null;
/** Who wrote it, by the number of the member, null for the user. The text, and how many minutes ago. */
type Said = [member: number | null, text: string, minutesAgo: number];

interface MadeUp {
  /** The members of the group in order, the first is number 1: ID, ZCONTACTNAME, ZFIRSTNAME. */
  members?: [id: string, name: Value, first?: Value][];
  said?: Said[];
  ownNames?: [id: string, name: string][];
  /** Chats with one person, each with one message. */
  chats?: [id: string, name: Value][];
  contacts?: { ZLID?: string; ZWHATSAPPID?: string; ZFULLNAME?: Value; ZGIVENNAME?: Value; ZBUSINESSNAME?: Value }[];
  pairs?: { table?: string; columns?: [linked: string, phone: string]; rows: [linked: string, phone: string][] };
}

let dir: string;
let paths: WhatsAppMacPaths;
const nextTo = (name: string) => path.join(path.dirname(paths.dbPath), name);

function writeDb(file: string, tables: Record<string, Record<string, Value>[]>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  const db = new DatabaseSync(file);
  for (const [table, rows] of Object.entries(tables)) {
    const columns = Object.keys(rows[0]);
    db.exec(`CREATE TABLE ${table} (${columns.join(', ')})`);
    const insert = db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(', ')})`);
    for (const row of rows) insert.run(...columns.map((column) => row[column] ?? null));
  }
  db.close();
}

function build({ members = [], said = [], ownNames = [], chats = [], contacts, pairs }: MadeUp): void {
  const at = (minutesAgo: number) => coreData(NOW - minutesAgo * 60_000);
  writeDb(paths.dbPath, {
    ZWACHATSESSION: [
      { Z_PK: 1, ZCONTACTJID: GROUP, ZPARTNERNAME: 'Northwind launch', ZLASTMESSAGEDATE: at(said.at(-1)?.[2] ?? 1), ZSESSIONTYPE: 1 },
      ...chats.map(([id, name], index) => ({ Z_PK: index + 2, ZCONTACTJID: id, ZPARTNERNAME: name, ZLASTMESSAGEDATE: at(5), ZSESSIONTYPE: 0 })),
    ],
    ZWAMESSAGE: [
      ...said.map(([member, text, minutesAgo], index) => ({
        Z_PK: index + 1, ZCHATSESSION: 1, ZISFROMME: member === null ? 1 : 0, ZTEXT: text, ZMESSAGEDATE: at(minutesAgo), ZMESSAGETYPE: 0,
        ZGROUPMEMBER: member, ZSTANZAID: `G${index + 1}`,
      })),
      ...chats.map((_, index) => ({
        Z_PK: 100 + index, ZCHATSESSION: index + 2, ZISFROMME: 0, ZTEXT: 'Good morning', ZMESSAGEDATE: at(5), ZMESSAGETYPE: 0, ZGROUPMEMBER: null, ZSTANZAID: `P${index + 1}`,
      })),
    ],
    ZWAGROUPMEMBER: (members.length ? members : [[linked(1) + LID, null] as const]).map(([id, name, first = null], index) =>
      ({ Z_PK: index + 1, ZMEMBERJID: id, ZCONTACTNAME: name, ZFIRSTNAME: first })),
    ZWAPROFILEPUSHNAME: (ownNames.length ? ownNames : [['', '']]).map(([ZJID, ZPUSHNAME], index) => ({ Z_PK: index + 1, ZJID, ZPUSHNAME })),
  });
  if (contacts) writeDb(nextTo('ContactsV2.sqlite'), { ZWAADDRESSBOOKCONTACT: contacts });
  if (pairs) {
    const [one, two] = pairs.columns ?? ['ZLID', 'ZPHONENUMBER'];
    writeDb(nextTo('LID.sqlite'), { [pairs.table ?? 'ZWAPHONENUMBERLIDPAIR']: pairs.rows.map(([lid, number]) => ({ [one]: lid, [two]: number })) });
  }
}

const adapter = (options: WhatsAppMacOptions = {}) =>
  createWhatsAppMacAdapter({ platform: 'darwin', paths, userIds: async () => USER, ...options });

async function messagesOf(chatId: string, options?: WhatsAppMacOptions) {
  const result = await adapter(options).readConversations([chatId], 0, 40);
  if (!result.ok) throw new Error(`The read failed: ${JSON.stringify(result)}`);
  return result.value[0];
}

async function sendersOf(madeUp: Omit<MadeUp, 'said'>): Promise<string[]> {
  build({ ...madeUp, said: madeUp.members!.map((_, index): Said => [index + 1, 'Morning', 50 - index]) });
  return (await messagesOf(GROUP)).messages.map(({ sender }) => sender);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsapp-names-'));
  paths = { ...defaultWhatsAppMacPaths(dir), appPaths: [] };
  for (const name of ['T3_DATA_DIR', 'T3CODE_HOME', 'T3_CLI_BIN', 'COMMAND_INBOX_CONFIG']) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('What WhatsApp keeps in the place of a name', () => {
  it.each([CODE, LONG_CODE, CODE.slice(1), LONG_CODE.slice(1), linked(1), linked(1) + LID, phone(1) + PHONE, `${linked(1)}:12${LID}`, '', null])(
    'is no name: %s', (value) => expect(whatsappName(value)).toBe('')
  );

  it.each(['Riley', '+Love', 'Dana Reyes', 'K8', '4711', 'Ana', 'AB+ donors', 'Team=Work', `+${phone(1)}`, '+1 555-010-0001'])(
    'is a name or a number: %s', (value) => expect(whatsappName(value)).toBe(value)
  );

  it('loses the marks nobody sees around a number', () => {
    expect(whatsappName('\u200e+1\u00a0555\u2011010\u20110001\u202c')).toBe('+1\u00a0555\u2011010\u20110001');
  });

  it('is a code for every time that WhatsApp can write in it', () => {
    const varint = (value: number): number[] => (value > 127 ? [(value % 128) | 128, ...varint(Math.floor(value / 128))] : [value]);
    for (let day = 0; day < 4000; day++) {
      const time = varint(1_450_000_000 + day * 86_400 + day);
      expect(isWhatsAppCode(Buffer.from([0x18, ...time, 0x20, 1]).toString('base64')), String(day)).toBe(true);
    }
  });
});

describe('Whom a message in a group speaks to', () => {
  const [riley, lee, user] = [`@${linked(1)}`, `@${linked(2)}`, `@${linked(9)}`];
  const to = (text: string) => speaksTo(text, (digits) => digits === linked(9));

  it.each([
    `${riley} can you print the posters?`, `Hi ${riley}, can you print them?`, `Good morning ${riley} are they ready?`, `Can you print them, ${riley}?`,
    `Thanks ${riley}`, `The deck is ready, ${riley} can you print it?`, `Done.\n${riley} please check`, `[Photo] ${riley} for you`, `${riley} ${lee} who is there?`,
    `All good 👍 ${riley} go ahead`, `The posters are ready\n${riley} bring them to the office`, `Thank you so much ${riley}`, `${riley} is it ready?`,
    `Can you print these ${riley}?`, `Ok ${riley} did you print them?`, `Please let me know, ${riley}`, `Please let me know ${riley}`, `Can you give me a call, ${riley}?`,
    `Thanks for that ${riley}, can you print it?`, `${riley} and ${lee} can you print them?`, `${riley} and Sam, can you print them?`, `${riley} is the deck ready?`,
    `${riley} I need the file, can you send it?`, `${riley} need the file, can you send it?`, `${riley} fixed it, thanks`, `${riley} the van is broken, can you call them?`,
    `Assalam o alaikum ${riley}`, `Can you check ${riley}?`, `Done ${riley}?`, `Will do ${riley}`, `${riley} thanks for the file, can you send the other one?`, `${riley} who has the keys?`,
    `Kindly ${riley} share the file`, `Any update ${riley}?`, `Is it ready ${riley}?`, `Good to know ${riley}`, `${riley} or ${lee} can you print it?`,
  ])('to somebody else: %s', (text) => expect(to(text)).toBe('others'));

  it.each([`${user} can you print them?`, `I asked ${user} to print them`, `${riley} and ${user}, who is there?`])(
    'to the user: %s', (text) => expect(to(text)).toBe('you')
  );

  it.each([
    `Can you ask ${riley}?`, `Who goes with ${riley}?`, `I think ${riley} will bring them. When do we start?`, `We need ${riley} to print them`,
    `Write to info${riley}.example`, 'Who is there?', `The posters are from ${riley}`, `Can ${riley} bring them?`, `Did ${riley} send you the file?`,
    `If ${riley} is late, can you start without them?`, `Tomorrow ${riley} is away, can you drive?`, `${riley} is late, can you start?`,
    `${riley}'s van broke down, can you drive?`, `${riley} and I are late, can you start?`, `${riley} won't come. Can you drive?`, `Have you paid ${riley}?`,
    `${riley} has the keys, can you open the door?`, `${riley} and ${lee} are late, can you start?`, `${riley} and Sam are late, can you start?`,
    `${riley} broke the van, can you drive?`, `${riley} just called, can you ring back?`, `${riley} and ${lee} have the keys, can you open the door?`,
    `${riley} is the one with the keys, can you open the door?`, `${riley} did it, can you check?`, `I gave the keys to ${riley}, can you open the door?`,
    `Can you ask ${riley}, ${lee}?`, `Can you ask ${riley}, ${lee} and Sam?`, `Can you ask Sam & ${riley}?`, `Puoi chiedere a ${riley}?`, `${riley} ko bata do, will you?`,
    `Thanks ${riley}! Can somebody send me the file?`, `Thanks ${riley}. Anyone up for lunch?`, `Can you bring ${riley}?`, `Can you pick up ${riley}?`, `Is it ${riley}?`,
    `Can you train ${riley}?`, `Are you inviting ${riley}?`, `Peux-tu appeler ${riley} ?`, `${riley} cannot come, can you drive?`, `${riley}'ll be late, can you start?`,
    `${riley} arrives at five, can you pick them up?`, `${riley} off today, can you cover?`, `${riley} is the one with the keys - can you open the door?`,
    `${riley} is our driver today so can you open the door?`, `Thanks ${riley}! Who can send me the file?`, `Thanks ${riley}! Can one of you send me the file?`,
    `Where's ${riley}?`, `Can your team call ${riley}?`, `Who brings it, ${riley} or ${lee}?`, `${riley} brings the van. Can you bring the food?`,
  ])('to everybody: %s', (text) => expect(to(text)).toBeUndefined());

  it('takes no longer for a long message', () => {
    expect(to(`${'The posters are ready and '.repeat(20_000)}here. ${riley} can you bring them?`)).toBe('others');
    expect(to(`${`${riley} and then `.repeat(4_000)}`)).toBe('others');
  });

  it('to nobody who is known, when an ID could be the user', () => {
    expect(speaksTo(`${riley} can you print them?`, () => null)).toBeUndefined();
  });

  it('to nobody by a number that is no ID', () => {
    const isOwn = (digits: string) => (digits === '250000' ? undefined : false);
    expect(speaksTo('@250000 is too much, can you ask again?', isOwn)).toBeUndefined();
    expect(speaksTo(`${riley} can you ask again? @250000 is too much`, isOwn)).toBe('others');
  });
});

describe('Names of people in a group', () => {
  it('takes the name somebody gave themselves when WhatsApp keeps a code in the place of the saved one', async () => {
    expect(await sendersOf({
      members: [[linked(1) + LID, CODE], [linked(2) + LID, LONG_CODE, LONG_CODE], [linked(3) + LID, linked(3), CODE]],
      ownNames: [[linked(1) + LID, 'Riley'], [linked(2) + LID, 'Lee'], [linked(3) + LID, CODE]],
    })).toEqual(['~Riley', '~Lee', 'Group member 0003']);
  });

  it('takes the saved name first, then the one of the chat, the own one, the number and the end of the ID', async () => {
    const member = (end: number): [string, string] => [linked(end) + LID, CODE];
    expect(await sendersOf({
      members: [[linked(1) + LID, 'Dana Reyes'], member(2), member(3), member(4), member(5), member(6), member(7)],
      contacts: [{ ZLID: linked(2) + LID, ZWHATSAPPID: phone(2) + PHONE, ZFULLNAME: 'Lee Okafor' }],
      chats: [[phone(3) + PHONE, 'Sam from Northwind'], [phone(4) + PHONE, `+${phone(4)}`]],
      ownNames: [1, 2, 3, 4].map((end): [string, string] => [linked(end) + LID, `Own ${end}`]),
      pairs: { rows: [3, 4, 5].map((end) => [linked(end) + LID, phone(end) + PHONE]) },
    })).toEqual(['Dana Reyes', 'Lee Okafor', 'Sam from Northwind', '~Own 4', `+${phone(5)}`, 'Group member 0006', 'Group member 0007']);
  });

  it.each([
    ['ZWAZACCOUNT', 'ZIDENTIFIER', linked(1), `+${phone(1)}`],
    ['ZWAPHONENUMBERLIDPAIR', 'ZLID', linked(1) + LID, phone(1)],
  ])('finds the number of a linked ID in %s, and the names that stand by the number', async (table, column, lid, number) => {
    expect(await sendersOf({
      members: [[linked(1) + LID, CODE]], ownNames: [[phone(1) + PHONE, 'Riley']],
      pairs: { table, columns: [column, 'ZPHONENUMBER'], rows: [[lid, number], [linked(2), phone(2)]] },
    })).toEqual(['~Riley']);
  });

  it('finds what stands by the linked ID of a member who is listed by the number', async () => {
    expect(await sendersOf({
      members: [[phone(1) + PHONE, null], [phone(2) + PHONE, `\u200e+1 555-010-0002`]],
      contacts: [{ ZLID: linked(1) + LID, ZWHATSAPPID: phone(1) + PHONE, ZFULLNAME: null, ZGIVENNAME: 'Riley' }],
    })).toEqual(['Riley', '+1 555-010-0002']);
  });

  it('does without a file or a column that this WhatsApp does not have', async () => {
    const members: MadeUp['members'] = [[linked(1) + LID, CODE]];
    const ownNames: MadeUp['ownNames'] = [[linked(1) + LID, 'Riley']];
    expect(await sendersOf({ members, ownNames })).toEqual(['~Riley']);
    expect(await sendersOf({ members, ownNames, contacts: [{ ZFULLNAME: 'Riley Chen' }], pairs: { table: 'OTHER', rows: [[linked(1), phone(1)]] } })).toEqual(['~Riley']);
    fs.writeFileSync(nextTo('ContactsV2.sqlite'), 'no database');
    fs.rmSync(nextTo('LID.sqlite'));
    fs.mkdirSync(nextTo('LID.sqlite'));
    expect((await messagesOf(GROUP)).messages[0].sender).toBe('~Riley');
  });

  it('writes nothing into the files it reads the names from', async () => {
    build({
      members: [[linked(1) + LID, CODE]], said: [[1, 'Morning', 5]], contacts: [{ ZLID: linked(1) + LID, ZFULLNAME: 'Riley Chen' }], pairs: { rows: [[linked(1), phone(1)]] },
    });
    const files = ['ChatStorage.sqlite', 'ContactsV2.sqlite', 'LID.sqlite'].map(nextTo);
    const before = files.map((file) => fs.readFileSync(file).toString('base64'));
    expect((await messagesOf(GROUP)).messages[0].sender).toBe('Riley Chen');
    expect(files.map((file) => fs.readFileSync(file).toString('base64'))).toEqual(before);
  });

  it('names the other side of a chat that holds a code or a number', async () => {
    const chats: MadeUp['chats'] = [[linked(1) + LID, CODE], [phone(2) + PHONE, `+${phone(2)}`], [linked(3) + LID, linked(3)]];
    build({ chats, contacts: [{ ZLID: linked(1) + LID, ZFULLNAME: 'Riley Chen' }], ownNames: [[linked(2) + LID, 'Lee']], pairs: { rows: [[linked(2), phone(2)]] } });
    expect((await messagesOf(chats[0][0])).chat).toMatchObject({ name: 'Riley Chen', alias: null });
    expect((await messagesOf(chats[1][0])).chat).toMatchObject({ name: `+${phone(2)}`, alias: '~Lee' });
    const { chat, messages } = await messagesOf(chats[2][0]);
    expect([chat.name, messages[0].sender]).toEqual(['Unknown contact 0003', 'Unknown contact 0003']);
    const list = await adapter().listChats();
    expect(list.ok && list.value.map(({ name }) => name).some((name) => name.includes(CODE) || name.includes(linked(3)))).toBe(false);
  });

  it('waits for the contacts while WhatsApp has them locked, and not for ever', async () => {
    build({ members: [[linked(1) + LID, CODE]], said: [[1, 'Morning', 5]], contacts: [{ ZLID: linked(1) + LID, ZFULLNAME: 'Riley Chen' }] });
    const whatsapp = new DatabaseSync(nextTo('ContactsV2.sqlite'));
    whatsapp.exec('BEGIN EXCLUSIVE');
    const reader = adapter();
    const read = async () => {
      const result = await reader.readConversations([GROUP], 0, 40);
      return result.ok ? `${result.value[0].messages[0].sender}${result.namesLocked ? ', for now' : ''}` : result.reason;
    };
    expect([await read(), await read(), await read()]).toEqual(['busy', 'busy', 'Group member 0001, for now']);
    whatsapp.close();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    expect(await read()).toBe('Riley Chen');
  });

  it('looks for the IDs of the user again soon when they could not be read, and reads the chats again only for new ones', async () => {
    build({ members: [[linked(1) + LID, 'Riley']], said: [[1, `@${linked(9)} can you print them?`, 5]] });
    const none = { linked: '', phone: '' };
    const userIds = vi.fn(async () => USER).mockResolvedValueOnce(none).mockResolvedValueOnce(none);
    const open = vi.fn(async () => {});
    const reader = adapter({ userIds, open });
    const text = async () => {
      const result = await reader.readConversations([GROUP], 0, 40);
      return result.ok && result.value[0].messages[0].text;
    };
    const unknown = `@${linked(9)} can you print them?`;
    expect([await text(), await text()]).toEqual([unknown, unknown]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    expect([await text(), await text()]).toEqual([unknown, unknown]);
    expect([userIds.mock.calls.length, open.mock.calls.length]).toEqual([2, 1]);
    vi.setSystemTime(Date.now() + 61_000);
    expect([await text(), await text()]).toEqual(['@You can you print them?', '@You can you print them?']);
    expect([userIds.mock.calls.length, open.mock.calls.length]).toEqual([3, 2]);
  });

  it('reads again when only the contacts changed', async () => {
    build({ members: [[linked(1) + LID, CODE]], said: [[1, 'Morning', 5]] });
    const reader = adapter();
    const sender = async () => {
      const result = await reader.readConversations([GROUP], 0, 40);
      return result.ok && result.value[0].messages[0].sender;
    };
    expect(await sender()).toBe('Group member 0001');
    writeDb(nextTo('ContactsV2.sqlite'), { ZWAADDRESSBOOKCONTACT: [{ ZLID: linked(1) + LID, ZFULLNAME: 'Riley Chen' }] });
    expect(await sender()).toBe('Riley Chen');
  });
});

describe('Mentions in a group', () => {
  it('shows the name behind the sign, `@You` for the user, and leaves what is no ID', async () => {
    const text = `@${linked(1)} and @${phone(2)}, ask @${linked(9)} or @${linked(8)}. Row @12345678 has it, or info@${linked(1)}.example.`;
    build({ members: [[linked(1) + LID, CODE], [phone(2) + PHONE, 'Lee Okafor']], ownNames: [[linked(1) + LID, 'Riley']], said: [[2, text, 5]] });
    const [message] = (await messagesOf(GROUP)).messages;
    expect(message.text).toBe(`@~Riley and @Lee Okafor, ask @You or @${linked(8)}. Row @12345678 has it, or info@${linked(1)}.example.`);
    expect(message.keyText).toBe(text);
  });

  it('knows the user by the other ID', async () => {
    build({ members: [[linked(1) + LID, 'Riley']], said: [[1, `@${linked(9)} can you print them?`, 5]], pairs: { rows: [[linked(9), phone(9)]] } });
    const [message] = (await messagesOf(GROUP, { userIds: async () => ({ linked: '', phone: phone(9) }) })).messages;
    expect(message).toMatchObject({ text: '@You can you print them?', speaksTo: 'you' });
  });

  it('takes no number for an ID that WhatsApp says nothing about', async () => {
    build({ members: [[linked(1) + LID, 'Riley']], said: [[1, 'Yes @250000 per ton, can you confirm today?', 5], [1, `@${linked(8)} can you confirm today?`, 4]] });
    expect((await messagesOf(GROUP)).messages.map((message) => message.speaksTo)).toEqual([undefined, 'others']);
  });

  it('says of a message whom it speaks to, and nothing of what the user wrote', async () => {
    build({ members: [[linked(1) + LID, 'Riley']], said: [[1, `@${linked(8)} can you?`, 9], [null, `@${linked(1)} can you?`, 8], [1, 'Can you?', 7]] });
    expect((await messagesOf(GROUP)).messages.map((message) => message.speaksTo)).toEqual(['others', undefined, undefined]);
  });
});

function makeConfig(teamMemberNames: string[] = []): RuntimeConfig {
  const config = loadConfig(dir, {}, 'linux');
  return { ...config, operatorNames: ['Alex Example'], workspaces: config.workspaces.map((workspace) => ({ ...workspace, teamMemberNames })) };
}

describe('Stored conversations of a group', () => {
  let store: Store;
  beforeEach(() => { store = new Store(':memory:'); });
  afterEach(() => store.close());

  const riley: MadeUp = {
    members: [[linked(1) + LID, CODE], [linked(2) + LID, 'Lee Okafor'], [linked(3) + LID, 'Alex Kim']], ownNames: [[linked(1) + LID, 'Riley']],
  };

  /** Reads as a sync does, with a fresh start each time unless `intake` is given. */
  async function collect(options: { userIds?: WhatsAppMacOptions['userIds']; team?: string[]; intake?: WhatsAppIntake } = {}): Promise<WhatsAppIntake> {
    const intake = options.intake ?? new WhatsAppIntake(store, makeConfig(options.team), adapter({ userIds: options.userIds ?? (async () => USER) }));
    await intake.connect();
    await intake.setSelection({ allChats: true, chatIds: [] });
    for (const item of (await intake.collect(NOW)).items) store.upsertCommsItem(item);
    return intake;
  }
  const stored = (): CommsItem => store.commsByConversationPrefix(`whatsapp-mac:${GROUP}`)[0];
  const verdict = async (said: Said[], options?: Parameters<typeof collect>[0]) => {
    build({ ...riley, said });
    store.deleteCommsByConversationPrefix('whatsapp-mac:', new Set());
    await collect(options);
    return stored().waitReason ?? stored().state;
  };

  it('waits on nobody while the newest message speaks to somebody else', async () => {
    const toRiley = `@${linked(1)} can you print the posters?`;
    expect(await verdict([[2, toRiley, 5]])).toBe('for_someone_else');
    expect(await verdict([[2, 'Can somebody send me the file?', 9], [2, toRiley, 5]])).toBe('for_someone_else');
    expect(await verdict([[2, toRiley, 5], [1, 'Thanks, will do', 4]])).toBe('acknowledged');
    expect(await verdict([[2, `Thanks @${linked(1)}!`, 5]])).toBe('for_someone_else');
    // They have the first name of the user.
    expect(await verdict([[2, `@${linked(3)} can you print the posters?`, 5]])).toBe('for_someone_else');
  });

  const toUser = `@${linked(9)} can you send me the file?`;
  const toRiley = `@${linked(1)} can you print the posters?`;
  it.each<[about: string, said: Said[], verdict: string]>([
    ['asked by a mention', [[2, toUser, 5]], 'needs_reply'],
    ['asked by a mention before', [[2, toUser, 9], [1, toRiley, 5]], 'needs_reply'],
    ['told by a mention before', [[2, `@${linked(9)} the file is broken`, 9], [1, toRiley, 5]], 'needs_reply'],
    ['asked by name before', [[2, 'Alex, can you send me the file?', 9], [1, toRiley, 5]], 'needs_reply'],
    ['asked by name after a thanks to somebody else', [[2, `Thanks @${linked(1)}! Alex, can you send me the file today?`, 5]], 'needs_reply'],
    ['asked by name before a word to somebody else', [[2, `Alex, can you send me the file? @${linked(1)} please print the posters`, 9], [1, 'Will do', 5]], 'needs_reply'],
    ['asked with everybody', [[2, toRiley, 9], [1, 'Can somebody send me the file?', 5]], 'needs_reply'],
    ['who has answered already', [[2, toUser, 9], [null, 'Here it is, sent the file', 8], [1, toRiley, 5]], 'for_someone_else'],
    ['who is thanked', [[2, `Thanks @${linked(9)}!`, 5]], 'acknowledged'],
  ])('knows the turn of the user %s', async (_about, said, expected) => expect(await verdict(said)).toBe(expected));

  it('takes a mention for the user while nobody can tell, and never one of somebody who writes there', async () => {
    const userIds = async () => ({ linked: '', phone: '' });
    expect(await verdict([[2, `@${linked(9)} can you print them?`, 5]], { userIds })).toBe('needs_reply');
    expect(await verdict([[1, 'Morning', 9], [2, `@${linked(1)} can you print them?`, 5]], { userIds })).toBe('for_someone_else');
  });

  it.each<[about: string, said: Said[], verdict: string]>([
    // In a group chat, a colleague's word stays needs_reply in the first look (the plan decides whether it settled the ask).
    ['answers in a group', [[2, 'Can you send me the file?', 9], [1, 'Sent the file', 5]], 'needs_reply'],
    ['answers, and asks somebody else', [[2, 'Can you send me the file?', 9], [1, `Sent the file. @${linked(2)} can you check it?`, 5]], 'for_someone_else'],
    ['told the user something', [[1, `@${linked(9)} the file is broken`, 9], [2, toRiley, 5]], 'needs_reply'],
    ['comes back to the user once all is settled', [[2, 'Can you send me the file?', 9], [null, 'Sent the file', 8], [1, `@${linked(9)} the file is broken`, 5]], 'needs_reply'],
  ])('knows a teammate only by the name they gave themselves, who %s', async (_about, said, expected) => {
    expect(await verdict(said, { team: ['Riley'] })).toBe(expected);
  });

  it('takes nobody else for a teammate', () => {
    expect([isTeammate('~Riley', ['Riley']), isTeammate('~Riley Chen', ['Riley'])]).toEqual([true, false]);
  });

  /** What an earlier version stored of the same messages: the code as a name and the digits in the text. */
  function storeAsBefore(said: Said[], state: CommsItem['state']): CommsItem {
    const now = stored();
    const messages = now.messages!.map(({ keyText, speaksTo: _none, ...message }, index) =>
      ({ ...message, sender: said[index][0] === 1 ? CODE : message.sender, text: keyText ?? message.text }));
    const before: CommsItem = {
      ...now, state, waitReason: null, direction: 'inbound', messages, preview: `${messages.at(-1)!.sender}: ${messages.at(-1)!.text}`,
      fullText: messages.map(({ sender, text }) => `${sender}: ${text}`).join('\n'),
    };
    store.deleteCommsByConversationPrefix('whatsapp-mac:', new Set());
    store.upsertCommsItem({ ...before, state: 'needs_reply' });
    if (state === 'archived') store.updateCommsState(before.id, 'archived');
    return stored();
  }

  const said: Said[] = [[2, 'Who brings the posters?', 9], [1, `@${linked(2)} I do`, 5]];

  it('gives names to a conversation from before, and brings back none that was archived', async () => {
    build({ ...riley, said });
    await collect();
    const before = storeAsBefore(said, 'archived');
    expect(before.preview).toContain(CODE);
    await collect();
    expect(stored()).toMatchObject({ id: before.id, state: 'archived', updatedAt: before.updatedAt, preview: '~Riley: @Lee Okafor I do' });
    expect(commsEventKey(stored())).toBe(commsEventKey(before));
    expect(stored().fullText).toBe('Lee Okafor: Who brings the posters?\n~Riley: @Lee Okafor I do');
  });

  it.each(['archived', 'needs_reply'] as const)('gives names once to one that is older than what each read covers, %s', async (state) => {
    build({ ...riley, said });
    await collect();
    const before = storeAsBefore(said, state);
    const old = said.map(([member, text, minutes]): Said => [member, text, minutes + 30 * DAY_MS / 60_000]);
    build({ ...riley, said: old });
    const reader = adapter();
    const reads = vi.spyOn(reader, 'readConversations');
    const intake = new WhatsAppIntake(store, makeConfig(), reader);
    await collect({ intake });
    await collect({ intake });
    expect(stored()).toMatchObject({ id: before.id, state, updatedAt: before.updatedAt, lastInboundAt: before.lastInboundAt, preview: '~Riley: @Lee Okafor I do' });
    expect(stored().messages!.map(({ sender }) => sender)).toEqual(['Lee Okafor', '~Riley']);
    // The second read covers this one alone, and is not made again.
    expect(reads.mock.calls.map(([chatIds]) => chatIds)).toEqual([null, [GROUP], null]);
  });

  const contacts: MadeUp['contacts'] = [{ ZLID: linked(2) + LID, ZFULLNAME: 'Lee Okafor' }];
  const madeUp: MadeUp = { ...riley, members: [[linked(1) + LID, CODE], [linked(2) + LID, CODE]] };
  /** Reads while WhatsApp has the contacts locked, as the third time in a row. They have nobody in them here. */
  function whileLocked() {
    const reader = adapter();
    const { readConversations } = reader;
    const locked = vi.spyOn(reader, 'readConversations').mockImplementation(async (...asked) => ({ ...await readConversations(...asked), namesLocked: true }) as never);
    return { locked, intake: new WhatsAppIntake(store, makeConfig(), reader) };
  }

  it('keeps the names of one that gets a message while WhatsApp has the contacts locked', async () => {
    const first: Said[] = [[2, 'Who brings the posters?', 9], [1, `@${linked(2)} can you?`, 8]];
    build({ ...madeUp, said: first, contacts });
    await collect();
    build({ ...madeUp, said: [...first, [2, 'I do', 5]], contacts: [{ ZLID: linked(8) + LID }] });
    await collect({ intake: whileLocked().intake });
    expect(stored().fullText).toBe('Lee Okafor: Who brings the posters?\n~Riley: @Lee Okafor can you?\nLee Okafor: I do');
    expect(stored().messages![1].keyText).toBe(first[1][1]);
  });

  it('leaves the names of an older one alone while WhatsApp has the contacts locked', async () => {
    const old = said.map(([member, text, minutes]): Said => [member, text, minutes + 30 * DAY_MS / 60_000]);
    build({ ...madeUp, said, contacts });
    await collect();
    storeAsBefore(said, 'needs_reply');
    build({ ...madeUp, said: old, contacts: [{ ZLID: linked(8) + LID }] });
    const { locked, intake } = whileLocked();
    const senders = () => stored().messages!.map(({ sender }) => sender);
    await collect({ intake });
    expect([locked.mock.calls.length, senders()]).toEqual([2, ['Lee Okafor', CODE]]);
    locked.mockRestore();
    build({ ...madeUp, said: old, contacts });
    await collect({ intake });
    expect(senders()).toEqual(['Lee Okafor', '~Riley']);
  });

  it('makes no new event of a name where only the user wrote', async () => {
    const only: Said[] = [[null, `@${linked(1)} can you print them?`, 5]];
    build({ ...riley, ownNames: [], said: only });
    await collect();
    const [before, asEarlier] = [stored(), storeAsBefore(only, 'needs_reply')];
    build({ ...riley, said: only });
    await collect();
    expect([before, asEarlier, stored()].map(({ fullText }) => fullText)).toEqual([
      'You: @Group member 0001 can you print them?', `You: ${only[0][1]}`, 'You: @~Riley can you print them?',
    ]);
    expect(new Set([before, asEarlier, stored()].map((item) => commsEventKey(item))).size).toBe(1);
  });

  it('calls nobody by a code whose messages are gone from WhatsApp', async () => {
    build({ ...riley, said });
    await collect();
    storeAsBefore(said, 'needs_reply');
    build({ chats: [[phone(2) + PHONE, 'Lee Okafor']] });
    await collect();
    expect(stored().messages!.map(({ sender }) => sender)).toEqual(['Lee Okafor', 'Group member']);
    expect(stored().fullText).not.toContain(CODE);
  });

  it('calls no chat by a code that is gone from WhatsApp', async () => {
    const chatId = linked(1) + LID;
    build({ chats: [[chatId, 'Riley Chen']] });
    await collect();
    const item = store.commsByConversationPrefix(`whatsapp-mac:${chatId}`)[0];
    store.renameCommsPeople({ ...item, contact: CODE, subject: CODE, messages: item.messages!.map((message) => ({ ...message, sender: CODE })) });
    build({ chats: [[phone(2) + PHONE, 'Lee Okafor']] });
    await collect();
    const [now] = store.commsByConversationPrefix(`whatsapp-mac:${chatId}`);
    expect([now.contact, now.subject, now.preview]).toEqual(['Unknown contact 0001', 'Unknown contact 0001', 'Unknown contact 0001: Good morning']);
  });
});

describe('The logs of the WhatsApp bridge', () => {
  const log = (...lines: string[]) => lines.map((line, index) => `[2026-12-20 10:0${index}:00 +00:00] ${line}`).join('\n');
  const read = (...lines: string[]) => extractLastMessages(log(...lines), 'WhatsApp', ['Alex Example'])!;

  it('never shows an ID, and keeps the text and the ID that a message has in keys', () => {
    const parsed = read(`Dana Reyes: @${linked(1)} can you print them?`, `${linked(2)}: Yes`);
    expect(parsed.messages.map(({ sender, text }) => `${sender}: ${text}`)).toEqual(['Dana Reyes: @Group member 0001 can you print them?', 'Group member 0002: Yes']);
    expect(parsed.tailBlock).not.toMatch(/\d{14}/);
    expect(parsed.messages[0].keyText).toBe(`@${linked(1)} can you print them?`);
    expect(parsed.messages[0].id).not.toBe(read(`Dana Reyes: @${linked(3)} can you print them?`).messages[0].id);
  });

  it('keeps people apart who have a code for a name', () => {
    const { messages } = read(`${CODE}: Can you send me the file?`, `${LONG_CODE}: Never mind, found it`, `${CODE}: Thanks`);
    const senders = messages.map(({ sender }) => sender);
    for (const sender of senders) expect(sender).toMatch(/^Group member \d{4}$/);
    expect([senders[0] === senders[2], senders[0] === senders[1]]).toEqual([true, false]);
  });

  it('takes no number that the user wrote for a person', () => {
    expect(read('Alex Example: We can do @250000 per ton', 'Dana Reyes: @250000 per ton, can you confirm today?').messages[1].speaksTo).toBeUndefined();
  });

  it('knows that somebody whom the user mentions is not the user', () => {
    const question = `Dana Reyes: @${linked(1)} can you print them?`;
    expect(read(question).messages[0].speaksTo).toBeUndefined();
    expect(read(`Alex Example: Ask @${linked(1)}`, question).messages[1].speaksTo).toBe('others');
  });

  it('still tells a group from a chat with one person', () => {
    const row = (...lines: string[]) => readCommsRow({
      id: 'comm_1', workspace: 'work', channel: 'WhatsApp', direction: 'inbound', state: 'waiting', conversationKey: 'whatsapp:northwind', contact: 'Northwind', subject: '',
      preview: '', fullText: '', messages: read(...lines).messages, sourceFile: 'a.md', threadId: null, threadLink: null, createdAt: '', updatedAt: '2026-12-20T10:00:00Z',
    }, { isSomeoneElse: () => false });
    expect(row(`${linked(1)}: Yes`, `${linked(2)}: No`).group).toBeTruthy();
    expect(row(`${linked(1)}: Yes`, 'Dana Reyes: No').group).toBeNull();
    expect(row('Lee Okafor: Yes', 'Dana Reyes: No').group).toBeTruthy();
  });

  it('leaves the numbers in the logs of other tools', () => {
    expect(extractLastMessages(log(`Dana Reyes: Order @${linked(1)}`), 'Slack', [])!.messages[0].text).toBe(`Order @${linked(1)}`);
  });
});

describe('A thanks with a mention', () => {
  it.each(['Thanks @You!', '@You thank you 🙏', 'Thanks @Group member 0001'])('closes: %s', (text) => expect(isClosingAcknowledgment(text, [], true)).toBe(true));
  it.each(['@You', '@You the file is broken', 'Thanks @You, and the file?'])('does not close: %s', (text) => expect(isClosingAcknowledgment(text, [], true)).toBe(false));
});
