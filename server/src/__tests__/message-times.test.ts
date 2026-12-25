import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectVaultComms } from '../collectors/comms.js';
import { Store } from '../db.js';
import { personToday, setPersonTimeZone } from '../person-time.js';
import type { CommsItem, RuntimeConfig } from '../types.js';

let vaultDir: string;
let store: Store;
beforeEach(() => {
  vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'message-times-'));
  fs.mkdirSync(path.join(vaultDir, 'meetings'));
  store = new Store(':memory:');
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-17T20:00:00.000Z') });
});
afterEach(() => {
  setPersonTimeZone(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  store.db.close();
  fs.rmSync(vaultDir, { recursive: true, force: true });
});

/** Dusk runs on a computer with the clock of `server`, for someone who lives in `person`. */
const runs = (server: string, person: string) => {
  vi.stubEnv('TZ', server);
  setPersonTimeZone(person);
};
const write = (name: string, text: string) => {
  const file = path.join(vaultDir, 'meetings', name);
  fs.writeFileSync(file, text);
  fs.utimesSync(file, new Date('2026-12-17T19:30:00.000Z'), new Date('2026-12-17T19:30:00.000Z'));
};
const CHAT = [
  '[2026-12-17 09:05:00] Dana Reyes: Can you send the menu?', '[2026-12-17 09:20] Operator: Here it is.',
  '[2026-12-17 18:30:10] Dana Reyes: Can you also send the price list?',
];
const THANKED = [...CHAT, '[2026-12-17 18:31:00] Dana Reyes: Thanks for the photos!'];
/** More than the forty that are stored. */
const photos = (sender: string) => Array.from({ length: 45 }, (_, i) => `[2026-12-17 18:32:${i + 10}] ${sender}: Photo ${i + 1} is up.`);
/** Still open, and so long that the message it is known by is no longer stored with it. */
const LONG_CHAT = [...THANKED, ...photos('Operator')];
const chat = (lines = CHAT) =>
  write('2026-12-17-dana-reyes-whatsapp.md', `---\ntitle: "Dana Reyes on WhatsApp, 17 December 2026"\n---\n# Dana Reyes on WhatsApp\n\n~~~text\n${lines.join('\n')}\n~~~\n`);
const mail = (received = '2026-12-17 10:22', text = 'Can you approve the banner?', file = '0900') =>
  write(`2026-12-17-studio-inbox-${file}.md`, '---\nsource: zoho-mail\naccount: studio@northwind.example\n' +
    `title: Team Inbox\n---\n- Sender: Omar Haddad <omar@lumen.example>\n- Subject: Banner\n- Received: ${received}\n\n${text}\n`);
const note = (lists: object) => write('2026-12-17-northwind-missive.md', `---\ntitle: "Northwind Missive comments"\n---\n# Northwind\n\n~~~json\n${JSON.stringify(lists)}\n~~~\n`);
const mina = (at: string) => ({ id: 'm1', delivered_at: Date.parse(at) / 1000, from_field: { name: 'Mina Park' }, preview: 'Could you call me tomorrow?' });
const teamMail = (at: string) => note({ external_messages: [mina(at)] });

const read = (): Record<string, CommsItem> => {
  const { items } = collectVaultComms({
    vaultDir, operatorNames: ['Operator'],
    workspaces: [{ id: 'studio', label: 'Studio', commsFilePatterns: [], threadTitlePatterns: [], trackerSources: [], teamMemberNames: [] }],
  } as unknown as RuntimeConfig);
  return Object.fromEntries(items.map((item) => [item.channel, item]));
};
const times = (item: CommsItem) => item.messages!.map(({ sentAt }) => sentAt);

describe('the times of chats and mails', () => {
  it('stay as they were where earlier versions counted them', () => {
    runs('Asia/Karachi', 'Asia/Karachi');
    chat();
    mail();
    teamMail('2026-12-17T19:05:00.000Z');
    const { WhatsApp, Email, Missive } = read();
    // As the version before this one read these files.
    expect(WhatsApp.messages).toEqual([
      { id: 'wa_da100889d11a', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-17T04:05:00.000Z', text: 'Can you send the menu?', syntheticId: true },
      { id: 'wa_4f7a7852256b', sender: 'Operator', isOperator: true, sentAt: '2026-12-17T04:20:00.000Z', text: 'Here it is.', syntheticId: true },
      { id: 'wa_a8e0a2a163bd', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-17T13:30:10.000Z', text: 'Can you also send the price list?', syntheticId: true },
    ]);
    expect(Email.messages).toEqual([{
      id: 'email_14bc1cfbc5d3', sender: 'Omar Haddad <omar@lumen.example>', isOperator: false, sentAt: '2026-12-17T05:22:00.000Z', text: 'Can you approve the banner?', syntheticId: true,
    }]);
    expect(Missive.fullText).toBe('[00:05] Mina Park: Could you call me tomorrow?');
    expect([WhatsApp.keyAt, Email.keyAt]).toEqual([undefined, undefined]);
    mail('2026-12-17');
    expect(times(read().Email)).toEqual(['2026-12-17T00:00:00.000Z']);
  });

  it.each([
    ['Europe/Berlin', '2026-12-17T17:30:10.000Z', '2026-12-17T09:22:00.000Z', '20:05'],
    ['America/New_York', '2026-12-17T23:30:10.000Z', '2026-12-17T15:22:00.000Z', '14:05'],
    ['Asia/Tokyo', '2026-12-17T09:30:10.000Z', '2026-12-17T01:22:00.000Z', '04:05'],
  ])('are the clock of a person in %s, whose Dusk runs on a computer on UTC', (person, chatAt, mailAt, clock) => {
    runs('UTC', person);
    chat();
    mail();
    teamMail('2026-12-17T19:05:00.000Z');
    const { WhatsApp, Email, Missive } = read();
    expect([WhatsApp.lastInboundAt, times(WhatsApp).at(-1), WhatsApp.updatedAt]).toEqual([chatAt, chatAt, chatAt]);
    expect(times(Email)).toEqual([mailAt]);
    // Keys keep what the version before this one read there.
    expect([WhatsApp.keyAt, Email.keyAt]).toEqual(['2026-12-17T13:30:10.000Z', '2026-12-17T10:22:00.000Z']);
    expect(Missive.fullText).toBe(`[${clock}] Mina Park: Could you call me tomorrow?`);
    expect(times(Missive)).toEqual(['2026-12-17T19:05:00.000Z']);
  });

  it.each([1e300, 1e12, 253_402_300_800, Date.parse('2036-12-17') / 1000, 'some day', null])('leave a mail that Missive dates %s in its place', (odd) => {
    runs('UTC', 'Europe/Berlin');
    const first = { ...mina('2026-12-17T19:05:00.000Z'), preview: 'Here is the plan.' };
    const asked = { id: 'm2', delivered_at: odd, from_field: { name: 'Omar Haddad' }, preview: 'Is the hall free on Monday?' };
    const answered = { id: 'm3', delivered_at: Date.parse('2026-12-17T19:10:00.000Z') / 1000, from_field: { name: 'Operator' }, preview: 'Yes, it is.' };
    const again = { ...asked, id: 'm4', preview: 'Or on Tuesday?' };
    for (const [list, expected] of [
      [[first, asked, answered], ['19:05:00.000', '19:05:00.001', '19:10:00.000']],
      [[first, answered, asked, again], ['19:05:00.000', '19:10:00.000', '19:10:00.001', '19:10:00.002']],
      [[asked, first, answered], ['19:04:59.999', '19:05:00.000', '19:10:00.000']],
    ] as const) {
      // Some lists begin with the newest.
      for (const external_messages of [list, list.toReversed()]) {
        note({ external_messages });
        const { Missive } = read();
        expect(Missive.messages!.map(({ id }) => id)).toEqual(list.map(({ id }) => id));
        expect(times(Missive)).toEqual(expected.map((time) => `2026-12-17T${time}Z`));
        expect(Missive.waitReason).toBe(list.at(-1) === answered ? 'operator_replied' : null);
      }
    }
    note({ external_messages: [asked] });
    expect(times(read().Missive)).toEqual(['2026-12-17T19:30:00.000Z']);
  });

  it('are read when a mail or a comment beside them is none, or has a number for a name', () => {
    runs('UTC', 'Europe/Berlin');
    const [first, second] = [mina('2026-12-17T19:05:00.000Z'), mina('2026-12-17T19:10:00.000Z')];
    note({
      external_messages: [first, null, { ...second, id: 'm2', from_field: { name: 42 }, preview: 'Is the hall free on Monday?' }],
      internal_comments: [null, { id: 'c1', body: 'I look into it.', created_at: second.delivered_at + 60, author: { name: {} } }],
    });
    expect(read().Missive.fullText).toBe('[20:05] Mina Park: Could you call me tomorrow?\n[20:10] Contact: Is the hall free on Monday?\n[20:11] Teammate: I look into it.');
  });

  it('are the one of the file for a message that is dated years ahead', () => {
    runs('UTC', 'UTC');
    chat(['[2036-12-17 09:05:00] Dana Reyes: Can you send the menu?']);
    expect(times(read().WhatsApp)).toEqual(['2026-12-17T19:30:00.000Z']);
    for (const ahead of ['17 Dec 20266 10:22 UTC', '2036-12-17 10:22', '2036-12-17']) {
      mail(ahead);
      expect([ahead, times(read().Email)]).toEqual([ahead, ['2026-12-17T19:30:00.000Z']]);
    }
  });

  it('are read as they say when they name a zone', () => {
    runs('UTC', 'America/New_York');
    chat(['[2026-12-17 22:47:55 +03:00] Dana Reyes: Can you send the menu?', '[2026-12-17 22:50 -08:00] [id A2] Dana Reyes: And the price list?']);
    expect(times(read().WhatsApp)).toEqual(['2026-12-17T19:47:55.000Z', '2026-12-18T06:50:00.000Z']);
    for (const named of ['2026-12-17T10:22:00+05:00', '2026-12-17T05:22:00Z', 'Thu, 17 Dec 2026 10:22:00 +0500', '2026-12-17 05:22 UTC', '2026-12-17 00:22 EST']) {
      mail(named);
      expect([named, times(read().Email)]).toEqual([named, ['2026-12-17T05:22:00.000Z']]);
    }
    for (const own of ['2026-12-17T10:22', 'Thu, 17 Dec 2026 10:22:00', 'December 17, 2026 10:22 AM', 'Thu Dec 17 10:22:00 2026']) {
      mail(own);
      expect([own, times(read().Email)]).toEqual([own, ['2026-12-17T15:22:00.000Z']]);
    }
  });

  it.each(['Pacific/Honolulu', 'America/New_York', 'Asia/Tokyo', 'Pacific/Auckland'])('stay on their day in %s when a mail names no more than that', (person) => {
    runs('UTC', person);
    for (const day of ['2026-12-17', '17 December 2026']) {
      mail(day);
      expect([day, personToday(new Date(times(read().Email)[0]!))]).toEqual([day, '2026-12-17']);
    }
  });
});

describe('a message whose time moves', () => {
  const pass = () => {
    for (const item of Object.values(read())) store.upsertCommsItem(item);
    return Object.fromEntries(store.listComms().map((item) => [item.channel, item]));
  };

  it.each([
    ['Asia/Karachi', 'Europe/Berlin', CHAT], ['Asia/Karachi', 'Asia/Tokyo', CHAT], ['Asia/Karachi', 'America/New_York', CHAT],
    ['Asia/Karachi', 'America/New_York', LONG_CHAT], ['UTC', 'Europe/Berlin', CHAT],
  ])('does not come in again when Dusk runs in %s and the person turns out to live in %s', (server, person, lines) => {
    // Until a zone is saved it is the computer's, on which earlier versions read mails.
    runs(server, server);
    chat(lines);
    mail();
    const before = pass();
    expect([before.WhatsApp.state, before.Email.state]).toEqual([lines === CHAT ? 'needs_reply' : 'waiting', 'needs_reply']);
    expect(before.WhatsApp.messages!.some(({ id }) => id === before.WhatsApp.sourceMessageId)).toBe(lines === CHAT);
    store.updateCommsState(before.WhatsApp.id, 'archived');
    expect(store.resolveCommsEvent(before.Email, 'resolved_by_reconciler')).toBe(true);

    for (const zone of [person, server, 'Pacific/Auckland', person]) {
      setPersonTimeZone(zone);
      pass();
      const now = pass();
      expect([zone, now.WhatsApp.state, now.Email.state]).toEqual([zone, 'archived', 'waiting']);
      expect(now.WhatsApp.messages!.map(({ id }) => id)).toEqual(before.WhatsApp.messages!.map(({ id }) => id));
      expect(now.Email.sourceMessageId).toBe(before.Email.sourceMessageId);
      expect(now.Email.lastInboundAt).toBe(read().Email.lastInboundAt);
      expect(now.WhatsApp.lastInboundAt).toBe(read().WhatsApp.lastInboundAt);
    }
  });

  it('does not hold up the next one', () => {
    runs('UTC', 'UTC');
    chat();
    mail();
    for (const { id } of Object.values(pass())) store.updateCommsState(id, 'archived');
    // Later on the same clocks, which is hours before the times stored above.
    setPersonTimeZone('Asia/Tokyo');
    chat([...CHAT, '[2026-12-17 19:30:00] Dana Reyes: Where is the price list?']);
    mail('2026-12-17 10:40', 'Is the banner fine?', '1100');
    expect(pass()).toMatchObject({
      WhatsApp: { state: 'needs_reply', lastInboundAt: '2026-12-17T10:30:00.000Z' },
      Email: { state: 'needs_reply', lastInboundAt: '2026-12-17T01:40:00.000Z', messages: { length: 2 } },
    });

    // An older copy of the log still changes nothing.
    chat();
    expect(pass().WhatsApp.messages).toHaveLength(4);
  });

  it('does not hold up the next one when it was stored with a time years ahead', () => {
    runs('UTC', 'UTC');
    mail();
    store.upsertCommsItem({ ...read().Email, lastInboundAt: '2036-12-17T10:22:00.000Z' });
    mail('2026-12-17 10:40', 'Is the banner fine?', '1100');
    expect(pass().Email).toMatchObject({ state: 'needs_reply', lastInboundAt: '2026-12-17T10:40:00.000Z', messages: { length: 2 } });
  });

  it.each(['17 Dec 20266 10:22 UTC', '2036-12-17 10:22'])('stays closed and does not hold up the next one when it says %s', (ahead) => {
    runs('UTC', 'UTC');
    mail(ahead);
    note({ external_messages: [mina('2036-12-17T10:22:00.000Z')] });
    for (const { id } of Object.values(pass())) store.updateCommsState(id, 'archived');
    // The notes are copied, which gives their files a new time.
    for (const name of ['2026-12-17-studio-inbox-0900.md', '2026-12-17-northwind-missive.md']) {
      fs.utimesSync(path.join(vaultDir, 'meetings', name), new Date('2026-12-17T19:50:00.000Z'), new Date('2026-12-17T19:50:00.000Z'));
    }
    expect(pass()).toMatchObject({ Email: { state: 'archived' }, Missive: { state: 'archived' } });
    // The next one came some minutes before the note about the first was written.
    mail('2026-12-17 19:20', 'Is the banner fine?', '1100');
    expect(pass().Email).toMatchObject({ state: 'needs_reply', lastInboundAt: '2026-12-17T19:20:00.000Z', messages: { length: 2 } });
  });

  it('does not hold up a next one that names its own zone', () => {
    runs('Asia/Karachi', 'Asia/Karachi');
    chat();
    pass();
    setPersonTimeZone('Asia/Tokyo');
    pass();
    // It is 10:45 on UTC, and in keys the one before it was written at 13:30.
    chat([...CHAT, '[2026-12-17 19:45:00 +09:00] Dana Reyes: Which size is it?']);
    const { WhatsApp } = pass();
    expect([WhatsApp.messages!.length, WhatsApp.lastInboundAt]).toEqual([4, '2026-12-17T10:45:00.000Z']);
  });

  it('does not hold up so many new ones that the last one before them is no longer stored', () => {
    runs('Asia/Karachi', 'Asia/Karachi');
    chat(THANKED);
    pass();
    setPersonTimeZone('Asia/Tokyo');
    chat([...THANKED, ...photos('Dana Reyes')]);
    expect(pass().WhatsApp.lastInboundAt).toBe('2026-12-17T09:32:54.000Z');
  });

  it('does not hold up the first answer in a chat where only the person wrote', () => {
    runs('Asia/Karachi', 'Asia/Karachi');
    chat([CHAT[1]]);
    expect(pass().WhatsApp.sourceMessageId).toBeNull();
    // Stored as 04:20 on UTC. The answer came at 02:00.
    setPersonTimeZone('Asia/Tokyo');
    chat([CHAT[1], '[2026-12-17 11:00:00] Dana Reyes: Thanks. Which size is it?']);
    expect(pass().WhatsApp).toMatchObject({ state: 'needs_reply', lastInboundAt: '2026-12-17T02:00:00.000Z' });
  });

  it('stays archived when an older mail of its thread is filed late', () => {
    runs('UTC', 'Europe/Berlin');
    mail('2026-12-17T10:22:00Z');
    store.updateCommsState(pass().Email.id, 'archived');
    mail('2026-12-17T08:00:00Z', 'Is the banner ready?', '1100');
    expect(pass().Email).toMatchObject({ state: 'archived', lastInboundAt: '2026-12-17T10:22:00.000Z' });
  });

  it('gives way to no older copy of its chat, on whichever clock it was stored', () => {
    // As an earlier version stored it, before the person saved their zone.
    runs('Asia/Karachi', 'Asia/Karachi');
    chat();
    pass();
    setPersonTimeZone('America/New_York');
    chat(CHAT.slice(0, 2));
    expect(pass().WhatsApp.messages).toHaveLength(3);

    // Only the newest line names its zone.
    setPersonTimeZone('Asia/Tokyo');
    chat();
    pass();
    const mixed = [...CHAT, '[2026-12-17 19:30:00] Dana Reyes: Where is the price list?', '[2026-12-17 19:45:00 +09:00] Dana Reyes: Found it. Which size is it?'];
    chat(mixed);
    expect(pass().WhatsApp.messages).toHaveLength(5);
    chat(mixed.slice(0, 4));
    expect(pass().WhatsApp.messages).toHaveLength(5);
  });
});
