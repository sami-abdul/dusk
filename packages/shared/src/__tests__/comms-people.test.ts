import { describe, expect, it } from 'vitest';
import {
  commsCallDay, commsDisplayName, commsFullName, countCommsPeople, emailAddressIn, findCommsPerson, groupCommsPeople, groupCommsRows,
  isWaitingOnOperator, normalizeChannelGroup, readCommsRow, spelledForNames, type CommsItem, type CommsMessage,
} from '../index.js';

const at = (day: number, hour = 9) => new Date(Date.UTC(2026, 11, day, hour)).toISOString();

let made = 0;
function item(patch: Partial<CommsItem> & { contact: string }): CommsItem {
  const day = Math.min(28, ++made);
  const text = patch.fullText ?? 'Hello';
  return {
    id: `comm_${made}`, workspace: 'studio', channel: 'WhatsApp', direction: 'inbound', state: 'waiting', waitReason: 'acknowledged',
    conversationKey: null, subject: patch.contact, preview: text, fullText: text, sourceFile: null, threadId: null, threadLink: null,
    lastActivityAt: at(day), createdAt: at(day), updatedAt: at(day), ...patch,
  };
}
const said = (sender: string, text: string, patch: Partial<CommsMessage> = {}): CommsMessage => ({
  id: `m-${sender}-${text}`, sender, isOperator: false, sentAt: at(1), text, ...patch,
});
const waiting = { state: 'needs_reply', waitReason: null } as const;
const draft = { direction: 'outbound_draft', state: 'pending_review', waitReason: null, threadId: 'thread-1' } as const;
const chat = (jid: string) => ({ conversationKey: `whatsapp-mac:${jid}` });
const mail = (address: string, subject = 'invoice') => ({
  channel: 'Email', conversationKey: `email:ops@studio.example:${subject}:${address}`,
});

const names = (...items: CommsItem[]) => groupCommsPeople(items).map((person) => person.name).sort();

describe('who is one person', () => {
  it('joins one person over WhatsApp, email and a draft', () => {
    const people = groupCommsPeople([
      item({ contact: 'Dana Reyes', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'Dana Reyes', ...mail('dana@northwind.example') }),
      item({ contact: 'dana  REYES', channel: 'WhatsApp', ...draft }),
      item({ contact: 'Lee Park', ...mail('lee@northwind.example') }),
    ]);
    expect(people).toHaveLength(2);
    const dana = people.find((person) => person.name === 'Dana Reyes')!;
    expect(dana.conversations.map((entry) => [entry.kind, entry.channelGroup, entry.canSend])).toEqual([
      ['draft', 'WhatsApp', 'draft_by_agent'], ['chat', 'Email', 'read_only'], ['chat', 'WhatsApp', 'open_app'],
    ]);
    expect(dana.conversations[1].account).toBe('ops@studio.example');
  });

  it('never joins two people on a first name', () => {
    expect(names(
      item({ contact: 'Dana', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'Dana', ...chat('491700000002@s.whatsapp.net') }),
      item({ contact: 'Dana', ...draft }),
      item({ contact: 'Dana R.', ...draft }),
      item({ contact: 'Dana Reyes', ...draft }),
    )).toEqual(['Dana', 'Dana', 'Dana', 'Dana R.', 'Dana Reyes']);
  });

  it('never joins anyone on a name they gave themselves in WhatsApp', () => {
    expect(names(
      item({ contact: '~Dana Reyes', ...chat('100200300400@lid') }),
      item({ contact: 'Dana Reyes', ...mail('dana@northwind.example') }),
    )).toEqual(['Dana Reyes', '~Dana Reyes']);
    expect(names(
      item({ contact: '~Dana Reyes', ...chat('100200300400@lid') }),
      item({ contact: '~Dana Reyes', ...chat('100200300401@lid') }),
    )).toHaveLength(2);
    // A chat with neither a name nor a number goes by the end of its ID.
    expect(names(
      item({ contact: 'Unknown contact 4321', ...chat('100200304321@lid') }),
      item({ contact: 'Unknown contact 4321', ...chat('100200314321@lid') }),
    )).toHaveLength(2);
  });

  it('does not count a label as a second name', () => {
    expect(names(
      item({ contact: 'Dana (Northwind)', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'Dana (Northwind)', ...chat('491700000002@s.whatsapp.net') }),
      item({ contact: 'Dana via Support', ...mail('dana@northwind.example') }),
      item({ contact: 'Dana via Support', ...mail('dana@studio.example') }),
    )).toHaveLength(4);
    expect(names(
      item({ contact: 'Dana Reyes (Northwind)', channel: 'Slack', conversationKey: 'D100' }),
      item({ contact: 'Dana Reyes', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'dana.reyes@studio.example', ...mail('dana.reyes@studio.example') }),
    )).toEqual(['Dana Reyes', 'dana.reyes@studio.example']);
  });

  it('does not take words that name nobody for a person', () => {
    for (const contact of ['the client', 'Client Team', 'der Kunde', 'el cliente', 'Team Inbox']) {
      expect(names(item({ contact, ...draft }), item({ contact, ...draft })), contact).toEqual([contact, contact]);
    }
    // The title of a log whose sender could not be read. A subject can hold a colon.
    const unread = (subject: string) => item({ contact: 'Morning Log', channel: 'Email', conversationKey: `email:ops@studio.example:${subject}` });
    expect(names(unread('plan'), unread('invoice'), unread('plan: march'), unread('agenda: june'))).toHaveLength(4);
    expect(names(
      item({ contact: 'Dana Reyes', ...mail('dana reyes', 'plan: march') }), item({ contact: 'Dana Reyes', ...draft }),
    )).toEqual(['Dana Reyes']);
  });

  it('does not take a company, a channel or a second person for a surname', () => {
    for (const contact of [
      'Dana, Northwind', 'Dana/Northwind', 'Dana of Northwind', 'Dana from Northwind', 'Dana - Northwind', 'Dana WhatsApp', 'Dana (work)',
      'Dana & Lee', 'Dana Reyes & Lee Park', 'Dana und Lee', 'Dana y Lee', 'Dana Reyes, Lee Park',
    ]) expect(commsFullName(contact, 'WhatsApp'), contact).toBeNull();
    expect(commsFullName('Dana Reyes, Lee Park', 'Email')).toBeNull();
    expect(commsFullName('Dana Reyes of Northwind')).toBe('dana reyes');
  });

  it('knows one name from two', () => {
    // A title, a name of two parts, and words that belong to a name.
    for (const contact of [
      'Jean-Pierre', 'Dana_Northwind', 'Dana:Northwind', 'Dana: Northwind', '[External] Dana', 'Dr. Khan', 'Dr.Khan', 'Mr Smith', 'Frau Müller',
      'Señor García', 'Uncle Bob', 'Karim bhai', 'Abdel Karim', 'van Dyke', 'the designer', 'la diseñadora', 'أبو علي', 'my designer',
    ]) expect(commsFullName(contact), contact).toBeNull();
    expect(commsFullName('Dr. Dana Khan')).toBe(commsFullName('Dana Khan'));
    expect(commsFullName('[External] Dana Khan')).toBe(commsFullName('Khan, Dr. Dana', 'Email'));
    expect(commsFullName('Jean-Pierre Dupont')).toBe(commsFullName('Jean Pierre DUPONT'));
    expect(commsFullName('Abdel Karim Reyes')).toBe('abdel karim reyes');
    expect(commsFullName('Maria E Lopez')).toBe('maria lopez');
    for (const contact of ['Maria e Joana', 'MARIA Y JOANA', 'Anna und Max', 'ANNA UND MAX', 'Anna Und Max', 'Anna ET Max']) expect(commsFullName(contact), contact).toBeNull();
    expect(names(
      item({ contact: 'Jean-Pierre', ...chat('491700000001@s.whatsapp.net') }), item({ contact: 'Jean-Pierre', ...chat('491700000002@s.whatsapp.net') }),
    )).toHaveLength(2);
  });

  it('tells two names apart that differ only by a number', () => {
    for (const [twelve, fourteen] of [
      ['Building Site 12', 'Building Site 14'], ['Building Site (12)', 'Building Site (14)'], ['Building Site - 12', 'Building Site - 14'],
      ['Building Site #12', 'Building Site #14'], ['Building Site: 12', 'Building Site: 14'], ['12 Building Site', '14 Building Site'],
      ['[12] Building Site', '[14] Building Site'], ['(12) Building Site', '(14) Building Site'], ['12 - Building Site', '14 - Building Site'],
      ['Building Site - 12 - Roof', 'Building Site - 14 - Roof'], ['Building Site (12) via Support', 'Building Site (14) via Support'],
      ['Building Site - 12 via Support', 'Building Site - 14 via Support'], ['Building Site (call at 2) (12)', 'Building Site (call at 2) (14)'],
      ['Building Site 1', 'Building Site 2'], ['موقع بناء ١٢', 'موقع بناء ١٤'],
      ['Project North 2024-0012', 'Project North 2024-0014'], ['Project North 2024-0012-001', 'Project North 2024-0014-001'],
      ['Project North 2024 0012 001', 'Project North 2024 0014 001'],
      // A phone number or a day stands beside it.
      ['Building Site 12 0170 0000001', 'Building Site 14 0170 0000001'], ['Building Site 12 +49 170 0000001', 'Building Site 14 +49 170 0000001'],
      ['+49 170 0000001 - 12 Building Site', '+49 170 0000001 - 14 Building Site'], ['Building Site (0170) 0000001 (12)', 'Building Site (0170) 0000001 (14)'],
      ['Building Site 12 - 2026-12-17', 'Building Site 14 - 2026-12-17'],
    ]) {
      const [one, other] = [chat('491700000001@s.whatsapp.net'), chat('491700000002@s.whatsapp.net')];
      expect(names(item({ contact: twelve, ...one }), item({ contact: fourteen, ...other })), twelve).toEqual([twelve, fourteen]);
    }
    const people = groupCommsPeople([
      item({ contact: 'Building Site 12', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'Building Site 14', ...chat('491700000002@s.whatsapp.net') }), item({ contact: 'building site 12', ...draft }),
    ]);
    expect(people.map(({ name, next }) => [name, next]).sort()).toEqual([['Building Site 12', 'draft'], ['Building Site 14', 'none']]);
    // The same number in the digits of another script, one that begins like a time, and one behind a letter that can stand for "and".
    expect(commsFullName('موقع بناء ١٢')).toBe(commsFullName('موقع بناء 12'));
    expect(['Building Site ۱۲', 'Building Site १२', 'Building Site 1:100', 'TOWER WEST E (12)'].map((contact) => commsFullName(contact)))
      .toEqual(['building site 12', 'building site 12', 'building site 1 100', 'tower west 12']);
  });

  it('takes no number for a name', () => {
    for (const contact of ['Dana 2', 'Dana (2)', '2 Dana', 'Dana 2 3', 'Dr. Khan 2', '2 Dr. Khan', 'Dr. 12', 'Dana via 2', '12 14', '(12)', 'Dana Reyes +1', 'Dana Reyes & 2']) {
      expect(commsFullName(contact), contact).toBeNull();
    }
    // Nobody knows whether it is one person with two phones, unless an address says so.
    expect(names(
      item({ contact: 'Dana Reyes', ...chat('491700000001@s.whatsapp.net') }), item({ contact: 'Dana Reyes 2', ...chat('491700000002@s.whatsapp.net') }),
    )).toEqual(['Dana Reyes', 'Dana Reyes 2']);
    expect(names(
      item({ contact: 'Dana Reyes', ...mail('dana@northwind.example') }), item({ contact: 'Dana Reyes 2', ...mail('dana@northwind.example', 'plan') }),
    )).toHaveLength(1);
    // A number alone says less than any name.
    expect(names(
      item({ contact: '+49 170 0000001', ...chat('491700000001@s.whatsapp.net') }), item({ contact: 'Dana', ...chat('491700000001@s.whatsapp.net') }),
    )).toEqual(['Dana']);
  });

  it('leaves out a number that is no part of the name', () => {
    for (const phone of [
      '0170 0000001', '0170/0000001', '0170 / 0000001', '0170 - 0000001', '+49 170 000-0001', '(+49 170 0000001)', '(+49) 170 0000001', '+49 (0) 170 0000001', '0049 (0) 170 0000001',
      '0044 20 7946 0958', '49 170 0000001', '4917000001', '491700000001', '06 12 34 56 78', '612 345 678', '612345678', '9123 4567', '91234567', '98765 43210', '555-0100',
      '+1 202\u2011555\u20110100', '+1 - 202 - 555 - 0100', '(202) 555-0100', '202 555 0100', '1-202-555-0100', '202-555-2010', '2025550100', '(02) 5550 0001', '٠١٧٠ ٠٠٠٠٠٠١',
      '0170 0000001 0171 0000002', '(0170 0000001, work)',
      // What can be a phone number is none of the name, also when it is something else.
      '0001234', '202400012',
      // A day and a time say when.
      '2026-12-17', '2026.12.17', '2026 12 17', '20261217', '17.12.2026', '17.12.26', '17.12.', '17.12', '17-12-2026', '12/24/2026', '12/24/26',
      '14:30', '2:30pm', '14:30h', '14:30 Uhr', '14.30', '14:30-15:00', '9-10:30', '2:30-3pm', '1:1', '2026-12-17 14:30',
    ]) expect([`Dana Reyes ${phone}`, `${phone} Dana Reyes`].map((contact) => commsFullName(contact)), phone).toEqual(['dana reyes', 'dana reyes']);
    for (const contact of [
      // A label with words says nothing, whatever number stands in it.
      'Dana Reyes (invoice 1042)', 'Dana Reyes - Unit 12', 'Dana Reyes via Studio 54', 'Dana Reyes at 2', 'Dana Reyes (call 14:30)', 'Dana Reyes - call 14:30', 'Dana Reyes (Ext: 12)',
      'Dana Reyes (Northwind - 12)', '[Unit 12] Dana Reyes', 'Dana Reyes 14:30 CET', 'Dana Reyes (17.12.)', 'Dana Reyes (12/24)', 'Dana Reyes - 24 / 12', 'Dana Reyes @ 2',
    ]) expect(commsFullName(contact), contact).toBe('dana reyes');
    expect(commsFullName('(0170) 0000001 Dana Reyes (2)')).toBe('dana reyes 2');
    // Whoever wrote that name gave it to themselves, also when their phone number stands before it.
    expect(['~Dana Reyes', '+49 170 0000001 ~Dana Reyes'].map((contact) => commsFullName(contact))).toEqual([null, null]);
    expect(commsFullName('Dana Reyes ~ Northwind')).toBe('dana reyes northwind');
  });

  it('turns a name round as a directory writes it, and leaves its number behind it', () => {
    const inMail = (contact: string) => commsFullName(contact, 'Email');
    expect(['Reyes, Dana (2)', 'Reyes, Dana 2', 'Dana Reyes (2)'].map(inMail)).toEqual(Array(3).fill('dana reyes 2'));
    expect([inMail('Reyes, Dana Maria (2)'), inMail('[12] Reyes, Dana')]).toEqual(['dana maria reyes 2', '12 dana reyes']);
  });

  it('takes one address for one person, whatever number stands in the name', () => {
    // A help desk counts its tickets there, also from an address that answers nobody.
    for (const address of ['help@vendor.example', 'no-reply@vendor.example']) {
      const ticket = (number: number) => item({ contact: `Ticket ${number}`, ...mail(address, `ticket ${number}`) });
      expect(names(ticket(1042), ticket(1043), ticket(1044)), address).toHaveLength(1);
      expect(names(ticket(1042), item({ contact: 'Dana Reyes', ...mail(address) }), ticket(1043), item({ contact: 'Lee Park', ...mail(address, 'invoice') })), address).toHaveLength(3);
    }
    const people = groupCommsPeople([
      item({ contact: 'Building Site 12', ...mail('office@site.example') }), item({ contact: 'Building Site 14', ...mail('office@site.example', 'roof') }),
      item({ contact: 'Building Site 12', ...draft }),
    ]);
    expect(people.map(({ conversations }) => conversations.length)).toEqual([3]);
    // One conversation of a shared inbox is no group because of that. Two addresses in it make one.
    const groupIn = (...from: string[]) => [
      from.map((address, index) => said(`Ticket ${1042 + index}`, 'Any news?', { external: true, address })),
      from.map((address, index) => said(`Ticket ${1042 + index} <${address}>`, 'Any news?')),
    ].map((messages) => readCommsRow(item({ contact: 'Ticket 1042', channel: 'Missive', messages })).group !== null);
    expect(groupIn('help@vendor.example', 'help@vendor.example')).toEqual([false, false]);
    expect(groupIn('help@vendor.example', 'help@northwind.example')).toEqual([true, true]);
  });

  it('reads a name with and without its accents as one', () => {
    expect(names(
      item({ contact: 'José Silva', ...mail('jose@northwind.example') }), item({ contact: 'Jose Silva', ...mail('jose@northwind.example', 'plan') }),
      item({ contact: 'JOSE SILVA', ...draft }),
    )).toHaveLength(1);
    expect(names(
      item({ contact: 'Søren Groß', ...chat('491700000001@s.whatsapp.net') }), item({ contact: 'Soren Gross', ...mail('soren@northwind.example') }),
    )).toHaveLength(1);
    // Vowel signs tell these two names apart.
    expect(commsFullName('रमा शर्मा')).not.toBe(commsFullName('राम शर्मा'));
  });

  it('keeps every word of a name that looks like an article', () => {
    expect(names(
      item({ contact: 'An Nguyen Van', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'My Nguyen Van', ...chat('491700000002@s.whatsapp.net') }),
    )).toEqual(['An Nguyen Van', 'My Nguyen Van']);
    expect(commsFullName('de Vries, Anna', 'Email')).toBe(commsFullName('Anna de Vries'));
  });

  it('files a mail to several people under none of them', () => {
    expect(names(
      item({ contact: 'dana@northwind.example', ...mail('dana@northwind.example') }),
      item({ contact: 'dana@northwind.example, lee@northwind.example', channel: 'Missive' }),
      item({ contact: 'Dana Reyes <dana@northwind.example>; Lee Park <lee@northwind.example>', channel: 'Outlook' }),
    )).toHaveLength(3);
    expect(names(
      item({ contact: 'dana@northwind.example', ...mail('dana@northwind.example') }),
      item({ contact: 'dana@northwind.example <Dana@northwind.example>', channel: 'Outlook' }),
    )).toEqual(['dana@northwind.example']);
  });

  it('joins on the same address or number whatever the name says', () => {
    const [person, ...rest] = groupCommsPeople([
      item({ contact: 'Dana', ...mail('dana@northwind.example', 'plan') }),
      item({ contact: 'Dana Reyes', ...mail('dana@northwind.example', 'invoice') }),
      item({ contact: 'dana@northwind.example', channel: 'Missive' }),
    ]);
    expect(rest).toEqual([]);
    expect(person.name).toBe('Dana Reyes');
    expect(names(
      item({ contact: '+49 170 000-0001', ...draft }),
      item({ contact: 'Dana', ...chat('491700000001@s.whatsapp.net') }),
    )).toEqual(['Dana']);
  });

  it('keeps workspaces apart', () => {
    expect(names(
      item({ contact: 'Dana Reyes', workspace: 'studio' }), item({ contact: 'Dana Reyes', workspace: 'northwind' }),
    )).toEqual(['Dana Reyes', 'Dana Reyes']);
  });

  it('does not take a shared mailbox or a notification address for a person', () => {
    expect(names(
      item({ contact: 'Dana Reyes', ...mail('hello@northwind.example') }),
      item({ contact: 'Lee Park', ...mail('hello@northwind.example') }),
      item({ contact: 'Lee Park', ...chat('491700000002@s.whatsapp.net') }),
      item({ contact: 'hello@northwind.example', channel: 'Missive' }),
    )).toEqual(['Dana Reyes', 'Lee Park', 'hello@northwind.example']);
    // A label or a family name in common does not make two people one, whoever wrote first.
    for (const [first, second] of [['Dana via Tracker', 'Lee via Tracker'], ['Dana Reyes', 'Lee Reyes']]) {
      expect(names(
        item({ contact: 'home@northwind.example', channel: 'Outlook' }),
        item({ contact: first, ...mail('home@northwind.example') }), item({ contact: second, ...mail('home@northwind.example') }),
      )).toEqual([first, second, 'home@northwind.example'].sort());
    }
    expect(names(
      item({ contact: 'D. Reyes', ...mail('dana@northwind.example') }), item({ contact: 'Dana', ...mail('dana@northwind.example', 'plan') }),
      item({ contact: 'Dana Reyes', ...mail('dana@northwind.example', 'launch') }),
    )).toHaveLength(3);
    // Only one name was seen so far, but the address says that more will come.
    expect(names(
      item({ contact: 'Dana Reyes', ...mail('notifications@tracker.example') }),
      item({ contact: 'notifications@tracker.example', channel: 'Outlook' }),
    )).toEqual(['Dana Reyes', 'notifications@tracker.example']);
  });

  it('reads names in other scripts, and "Last, First"', () => {
    expect(names(
      item({ contact: 'Jürgen Groß', ...chat('491700000003@s.whatsapp.net') }),
      item({ contact: 'Groß, Jürgen', ...mail('j.gross@northwind.example') }),
      item({ contact: 'ليلى حداد', ...chat('971500000001@s.whatsapp.net') }),
      item({ contact: 'ليلى حداد', ...mail('layla@northwind.example') }),
      item({ contact: '山田 花子', ...chat('819000000001@s.whatsapp.net') }),
      item({ contact: '山田 花子', ...draft }),
      item({ contact: '花子', ...draft }),
    )).toEqual(['Jürgen Groß', 'ليلى حداد', '花子', '山田 花子'].sort());
    expect(commsFullName('D. Reyes')).toBeNull();
    expect(commsFullName('Dana 2')).toBeNull();
    // The same letters in two Unicode forms.
    expect(commsFullName('Jürgen Groß')).toBe(commsFullName('Jürgen Groß'));
  });

  it('gives a group chat and a channel a row of their own', () => {
    const people = groupCommsPeople([
      item({ contact: 'Dana Reyes', subject: 'Dana Reyes (group)', ...chat('1203630000@g.us') }),
      item({ contact: 'Dana Reyes', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'Dana Reyes', subject: '#launch', channel: 'Slack', conversationKey: 'C100' }),
      item({ contact: 'Lee Park', subject: '#launch', channel: 'Slack', conversationKey: 'C100' }),
      item({ contact: 'Launch crew', conversationKey: 'whatsapp:launch-crew', messages: [said('Dana Reyes', 'In?'), said('Lee Park', 'Yes')] }),
      item({ contact: 'Launch crew', ...draft }),
      item({ contact: '#launch', channel: 'Slack', ...draft }),
    ]);
    expect(people.map((person) => [person.kind, person.name, person.conversations.length]).sort()).toEqual([
      ['group', '#launch', 3], ['group', 'Dana Reyes', 1], ['group', 'Launch crew', 2], ['person', 'Dana Reyes', 1],
    ]);
    expect(people.find((person) => person.name === 'Launch crew')!.lastLine).toEqual({
      fromYou: false, text: 'Yes', sender: 'Lee Park', unsent: false,
    });
  });

  it('sees a group in a chat log, also when the first to write has no name', () => {
    const read = (messages: CommsMessage[], isSomeoneElse?: (sender: string) => boolean) => groupCommsRows([readCommsRow(
      item({ contact: 'Launch crew', conversationKey: 'whatsapp:launch-crew', messages }), { isSomeoneElse }
    )]).people[0];
    const kind = (...messages: CommsMessage[]) => read(messages).kind;
    expect(kind(said('+49 170 0000001', 'Hi'), said('Dana Reyes', 'In?'), said('Lee Park', 'Yes'))).toBe('group');
    expect(kind(said('+49 170 0000001', 'Hi'), said('+49 170 0000002', 'Hi'))).toBe('group');
    // One person, before and after their number was saved, and what a teammate noted.
    expect(kind(said('+49 170 0000001', 'Hi'), said('Dana', 'In?'), said('Dana Reyes', 'Yes'), said('Lee Park', 'Note', { external: false }))).toBe('person');
    // In a shared inbox people are known by address only, or by name and address.
    expect(kind(said('dana@northwind.example', 'Hi'), said('lee@northwind.example', 'Hi'))).toBe('group');
    expect(kind(said('Dana Reyes <dana@northwind.example>', 'Hi'), said('Lee Park <lee@northwind.example>', 'Hi'))).toBe('group');
    expect(kind(said('dana@northwind.example', 'Hi'), said('Dana@Northwind.example', 'Hi'))).toBe('person');
    expect(kind(said('José', 'Hi'), said('Jose', 'Hi'))).toBe('person');
    expect(kind(said('Driver 1', 'Hi'), said('Driver 2', 'Hi'))).toBe('group');
    expect(kind(said('Dana Reyes', 'Hi'), said('Tracker', 'Issue 7 was closed', { automatedEvidence: true }))).toBe('person');
    // A teammate or a machine that writes there makes no group, and the line says who wrote it.
    const answered = [said('Dana Reyes', 'Is it fixed?', { external: true }), said('Lee Park', 'Yes', { external: true })];
    expect(read(answered, (sender) => sender === 'Lee Park')).toMatchObject({
      kind: 'person', lastLine: { fromYou: false, sender: 'Lee Park', text: 'Yes' },
    });
  });

  it('leaves a draft alone when its name fits a person and a group', () => {
    expect(groupCommsPeople([
      item({ contact: 'Dana', ...chat('1203630000@g.us') }), item({ contact: 'Dana', ...chat('491700000001@s.whatsapp.net') }),
      item({ contact: 'Dana', ...draft }),
    ])).toHaveLength(3);
  });

  it('gives a draft to the person of that full name, not to a group named after them', () => {
    const people = groupCommsPeople([
      item({ contact: 'Dana Reyes', ...chat('1203630000@g.us') }), item({ contact: 'Dana Reyes', ...mail('dana@northwind.example') }),
      item({ contact: 'Dana Reyes', ...draft }),
    ]);
    expect(people.map((person) => [person.kind, person.next]).sort()).toEqual([['group', 'none'], ['person', 'draft']]);
  });

  it('keeps the messages of one Slack chat together', () => {
    const [person, ...rest] = groupCommsPeople([
      item({ contact: 'dana', subject: 'Direct message', channel: 'Slack', conversationKey: 'D100', ...waiting }),
      item({ contact: 'dana', subject: 'Direct message', channel: 'Slack', conversationKey: 'D100', ...waiting }),
      item({ contact: 'dana', subject: 'Direct message', channel: 'Slack', conversationKey: 'D200', ...waiting }),
    ]);
    expect(rest).toHaveLength(1);
    expect([person, ...rest].map((entry) => entry.conversations.length).sort()).toEqual([1, 2]);
    expect(person.conversations[0].subject).toBeNull();
  });
});

describe('an address in a name', () => {
  it.each([
    ['Dana Reyes <Dana@Northwind.example>', 'dana@northwind.example'],
    ['Dana (dana@northwind.example), Lee', 'dana@northwind.example'],
    ['dana@northwind.example...', 'dana@northwind.example'],
    ['@studio, write to dana@mail.northwind.example', 'dana@mail.northwind.example'],
    ['dana@northwind', null], ['dana@northwind.e', null], ['@northwind.example', null], ['Dana Reyes', null],
    // It does not say which of the two it belongs to.
    ['dana@northwind.example@mail.example', null], ['dana@northwind.example@mail.example, lee@northwind.example', null],
  ])('is read from "%s"', (name, address) => expect(emailAddressIn(name)).toBe(address));

  it.each([
    'dana@northwind.example, lee@northwind.example', 'dana@northwind.example@mail.example, lee@northwind.example',
    'lee@northwind.example, dana@northwind.example@mail.example',
  ])('is nobody\'s when there are two: "%s"', (contact) => expect(names(
    item({ contact, ...draft, channel: 'Email' }), item({ contact: 'Lee Park', ...mail('lee@northwind.example') }),
  )).toHaveLength(2));

  it('is missed when the name goes on without an end, and such a name is nobody\'s', () => {
    const name = `Dana Reyes ${'of Northwind '.repeat(1_000)}`;
    expect(commsDisplayName(name)).toMatch(/^Dana Reyes of Northwind .*…$/);
    expect(commsDisplayName(name).length).toBeLessThanOrEqual(300);
    expect(commsFullName(name)).toBeNull();
    expect(names(
      item({ contact: name, ...chat('491700000001@s.whatsapp.net') }), item({ contact: name, ...mail('dana@northwind.example') }),
    )).toHaveLength(2);
  });
});

describe('a person', () => {
  it('waits since their oldest open message, on whichever channel', () => {
    const [dana] = groupCommsPeople([
      item({ contact: 'Dana Reyes', ...mail('dana@northwind.example'), ...waiting, lastInboundAt: at(14), lastActivityAt: at(14) }),
      item({ contact: 'Dana Reyes', ...chat('491700000001@s.whatsapp.net'), ...waiting, lastInboundAt: at(16), lastActivityAt: at(16) }),
      item({ contact: 'Dana Reyes', ...draft }),
    ]);
    expect([dana.next, dana.waitingSince]).toEqual(['you', at(14)]);
    expect(countCommsPeople([dana])).toEqual({ waiting: 1, drafts: 1, all: 1 });
  });

  it('says who has the next move', () => {
    const next = (...items: CommsItem[]) => groupCommsPeople(items).map((person) => [person.next, person.waitingSince]);
    expect(next(item({ contact: 'Dana Reyes', direction: 'waiting_external', waitReason: 'operator_replied', lastActivityAt: at(3) })))
      .toEqual([['them', at(3)]]);
    expect(next(item({ contact: 'Dana Reyes' }))).toEqual([['none', null]]);
    expect(next(item({ contact: 'Dana Reyes', state: 'archived', direction: 'waiting_external' }))).toEqual([['none', null]]);
    expect(next(item({ contact: 'Dana Reyes', ...draft }))).toEqual([['draft', null]]);
    // Answered from here in a linked account, which files the message as closed.
    const answered = item({ contact: 'Dana Reyes', channel: 'Slack', conversationKey: 'D1', state: 'archived', waitReason: null, lastActivityAt: at(2),
      messages: [said('Dana Reyes', 'Kommt das Logo?')], linkedReply: { connectorId: 'slack', generation: 1, recipient: 'D1', subject: '', answer: { text: 'Ja, morgen.', at: at(4) } } });
    expect(next(answered)).toEqual([['them', at(4)]]);
    expect(groupCommsPeople([answered])[0].lastLine).toEqual({ fromYou: true, text: 'Ja, morgen.', sender: null, unsent: false });
    // Its words can be gone. Then the last ones that are known stand there.
    const wordless = { ...answered, linkedReply: { ...answered.linkedReply!, answer: { text: '', at: at(4) } } };
    expect(groupCommsPeople([wordless])[0]).toMatchObject({ next: 'them', waitingSince: at(4), lastLine: { fromYou: false, text: 'Kommt das Logo?' } });
    // Of a Slack channel only mentions are read. Nobody can say that no one answered there.
    expect(next({ ...answered, conversationKey: 'C1', subject: '#launch' })).toEqual([['none', null]]);
    expect(next(item({ contact: '#launch', channel: 'Slack', ...draft, state: 'approved' }))).toEqual([['none', null]]);
    // An old answer of ours on one channel says nothing once the talk went on and closed on another.
    expect(next(
      item({ contact: 'Dana Reyes', ...mail('dana@northwind.example'), direction: 'waiting_external', waitReason: 'operator_replied', lastActivityAt: at(1) }),
      item({ contact: 'Dana Reyes', lastActivityAt: at(9) }),
    )).toEqual([['none', null]]);
  });

  it('stays open after an answer from here, until the operator puts the chat away', () => {
    const mention = (day: number, answeredOn: number, patch: Partial<CommsItem> = {}) => item({
      contact: 'Dana Reyes', channel: 'Slack', conversationKey: 'D1', state: 'archived', waitReason: null, lastActivityAt: at(day), updatedAt: at(answeredOn),
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'D1', subject: '', answer: { text: 'Ja.', at: at(answeredOn) } }, ...patch,
    });
    const put = (...items: CommsItem[]) => groupCommsPeople(items)[0].conversations.map(({ archived }) => archived ?? false);
    expect(put(mention(2, 3))).toEqual([false]);
    // Archive writes its own moment on the last message, and what was answered before goes with it
    expect(put(mention(2, 3), mention(4, 5))).toEqual([false, false]);
    expect(put(mention(2, 3), mention(4, 5, { updatedAt: at(6) }))).toEqual([true, true]);
    expect(put(mention(2, 3), item({ contact: 'Dana Reyes', channel: 'Slack', conversationKey: 'D1', state: 'archived', lastActivityAt: at(7), updatedAt: at(8) }))).toEqual([true, true]);
    // An answer after that, or in another chat, is not part of it
    expect(put(mention(2, 3, { updatedAt: at(4) }), mention(5, 6))).toEqual([false, true]);
    expect(put(mention(2, 3), mention(4, 5, { conversationKey: 'D2', updatedAt: at(6) }))).toEqual([true, false]);
  });

  it('never shows an unsent draft as something you wrote', () => {
    const messages = [said('Dana Reyes', 'Can we\nmove it?')];
    const [dana] = groupCommsPeople([
      item({ contact: 'Dana Reyes', messages }), item({ contact: 'Dana Reyes', ...draft, fullText: 'Sure, Tuesday.' }),
    ]);
    expect(dana.lastLine).toEqual({ fromYou: false, text: 'Can we move it?', sender: null, unsent: false });
    const [onlyDraft] = groupCommsPeople([item({ contact: 'Dana Reyes', ...draft, fullText: 'Sure, Tuesday.' })]);
    expect(onlyDraft.lastLine).toEqual({ fromYou: true, text: 'Sure, Tuesday.', sender: null, unsent: true });
  });

  it('never shows a teammate\'s comment as something they said', () => {
    const messages = [said('Dana Reyes', 'Can you do Friday?', { external: true }), said('Lee Park', 'Do not promise it', { external: false })];
    const line = (...own: CommsMessage[]) => groupCommsPeople([item({ contact: 'Dana Reyes', channel: 'Missive', messages: own })])[0].lastLine;
    expect(line(...messages)).toMatchObject({ text: 'Can you do Friday?', sender: null });
    expect(line(messages[1])).toMatchObject({ text: 'Do not promise it', sender: 'Lee Park' });
  });

  it('lists the last draft you sent, and none that was replaced', () => {
    const [dana, ...rest] = groupCommsPeople([
      item({ contact: 'Dana Reyes', ...draft, state: 'archived' }),
      item({ contact: 'Dana Reyes', ...draft, state: 'approved', updatedAt: at(4), fullText: 'First' }),
      item({ contact: 'Dana Reyes', ...draft, state: 'approved', updatedAt: at(5), fullText: 'Second' }),
      item({ contact: 'Lee Park', ...draft, state: 'archived' }),
    ]);
    expect(rest).toEqual([]);
    expect(dana.conversations).toHaveLength(1);
    expect(dana.lastLine).toMatchObject({ fromYou: true, text: 'Second', unsent: false });
    expect([dana.next, dana.waitingSince]).toEqual(['them', at(5)]);
    const answered = groupCommsPeople([
      item({ contact: 'Dana Reyes', ...draft, state: 'approved', updatedAt: at(5) }),
      item({ contact: 'Dana Reyes', lastActivityAt: at(6) }),
    ]);
    expect(answered.map((person) => person.next)).toEqual(['none']);
  });

  it('does not wait any more once a draft for that chat was sent', () => {
    const asked = item({ contact: 'Dana Reyes', ...waiting, ...chat('491700000001@s.whatsapp.net'), lastActivityAt: at(3) });
    const sent = (patch: Partial<CommsItem> = {}) => item({
      contact: 'Dana Reyes', ...draft, state: 'approved', createdAt: at(4), updatedAt: at(6), fullText: 'Thursday works.', ...patch,
    });
    const [answered] = groupCommsPeople([asked, sent()]);
    expect(answered).toMatchObject({ next: 'them', waitingSince: at(6), lastLine: { fromYou: true, text: 'Thursday works.' } });
    expect(answered!.conversations.map(({ next }) => next)).toEqual(['them', 'them']);
    expect(countCommsPeople([answered!]).waiting).toBe(0);
    // An older draft for something else that goes out after it takes nothing back
    expect(groupCommsPeople([asked, sent(), sent({ createdAt: at(2), updatedAt: at(8) })])[0]!.next).toBe('them');
    // They wrote again, also when that was before you sent it, or the draft went out on another channel, or never
    expect(groupCommsPeople([{ ...asked, lastActivityAt: at(7) }, sent()])[0]!.next).toBe('you');
    expect(groupCommsPeople([{ ...asked, lastActivityAt: at(5) }, sent()])[0]!.next).toBe('you');
    expect(groupCommsPeople([asked, sent({ channel: 'Email' })])[0]!.next).toBe('you');
    expect(groupCommsPeople([asked, sent({ state: 'pending_review' })])[0]!.next).toBe('you');
  });

  it('still waits when nothing says which of two mails a sent draft answers', () => {
    const [person] = groupCommsPeople([
      item({ contact: 'Dana Reyes', ...waiting, ...mail('dana@northwind.example', 'invoice'), lastActivityAt: at(2) }),
      item({ contact: 'Dana Reyes', ...waiting, ...mail('dana@northwind.example', 'launch'), lastActivityAt: at(3) }),
      item({ contact: 'Dana Reyes', ...draft, channel: 'Email', state: 'approved', createdAt: at(4), updatedAt: at(4) }),
    ]);
    expect(person).toMatchObject({ next: 'you', waitingSince: at(2) });
  });

  it('answers every open message of a direct chat in Slack with one sent draft', () => {
    const slack = { channel: 'Slack', conversationKey: 'D100' };
    const [person] = groupCommsPeople([
      item({ contact: 'Dana Reyes', ...waiting, ...slack, lastActivityAt: at(2) }),
      item({ contact: 'Dana Reyes', ...waiting, ...slack, lastActivityAt: at(3) }),
      item({ contact: 'Dana Reyes', ...draft, channel: 'Slack', state: 'approved', createdAt: at(4), updatedAt: at(4) }),
    ]);
    expect(person!.next).toBe('them');
  });

  it('answers a mail thread of a linked account with one sent draft, whatever number of mails it has', () => {
    const linkedReply = { connectorId: 'missive', generation: 1, recipient: 'dana@northwind.example', subject: 'Re: Plan' } as const;
    const nextWith = (first: string, second: string) => groupCommsPeople([
      item({ contact: 'Dana Reyes', channel: 'Missive', conversationKey: first, linkedReply, lastActivityAt: at(2) }),
      item({ contact: 'Dana Reyes', channel: 'Missive', conversationKey: second, linkedReply, ...waiting, lastActivityAt: at(3) }),
      item({ contact: 'Dana Reyes', ...draft, channel: 'Missive', state: 'approved', createdAt: at(4), updatedAt: at(4) }),
    ])[0]!.next;
    expect(nextWith('plan', 'plan')).toBe('them');
    expect(nextWith('plan', 'invoice')).toBe('you');
  });

  it('keeps the calls of one regular meeting together', () => {
    const call = { channel: 'Calls', waitReason: 'call', messages: [said('Call summary', 'Agreed on Friday')] } as const;
    const [sync, ...rest] = groupCommsPeople([item({ contact: 'Weekly', ...call, messages: [...call.messages] }), item({ contact: 'Weekly', ...call, messages: [...call.messages] })]);
    expect(rest).toEqual([]);
    expect(sync.conversations.map((entry) => entry.kind)).toEqual(['call', 'call']);
  });

  it('reads the number in the title of a call as one of the meeting, unless somebody has it in their name', () => {
    const call = (contact: string) => item({ contact, channel: 'Calls', waitReason: 'call', messages: [said('Call summary', 'Agreed on Friday')] });
    expect(names(call('Sprint 12 Review'), call('Sprint 13 Review'))).toHaveLength(1);
    expect(names(call('Weekly Sync 2026-12-17'), call('2026-12-24 Weekly Sync'), call('Weekly Sync (12/24)'), call('Weekly Sync - 24.12.'), call('Weekly Sync'))).toHaveLength(1);
    const dana = item({ contact: 'Dana Reyes', ...chat('491700000001@s.whatsapp.net') });
    expect(names(dana, call('Dana Reyes 1:1'), call('Dana Reyes 14:30'))).toEqual(['Dana Reyes']);
    // A draft for a group makes nobody of its name, and neither does one that was dropped.
    const crew = item({ contact: 'Sprint 12 Review', ...chat('1203630000@g.us') });
    expect(names(crew, item({ contact: 'Sprint 12 Review', ...draft }), call('Sprint 12 Review'), call('Sprint 13 Review'))).toHaveLength(2);
    expect(names(item({ contact: 'Sprint 12 Review', ...draft, state: 'archived' }), call('Sprint 12 Review'), call('Sprint 13 Review'))).toHaveLength(1);
    // Somebody who writes, or who gets a draft.
    for (const written of [chat('491700000002@s.whatsapp.net'), draft]) {
      const people = groupCommsPeople([
        item({ contact: 'Building Site 12', ...written }), item({ contact: 'Building Site 14', ...written, conversationKey: null }),
        call('Building Site 14'), call('Building Site 12: roof'), call('Building Site 16'), call('Building Site 18'),
        // The day and the number of the meeting stand beside the name.
        call('Building Site 12 - 2026-12-17'), call('Building Site 14 #3'), call('3 - Building Site 14'), call('2026-12-17 Building Site 12'),
        // And here is only a day or a time.
        call('Building Site 14:30'), call('Building Site 12:30pm'), call('Building Site 14-12-2026'), call('Building Site at 12'),
      ]);
      // Nobody is named like the others, so they stay one meeting.
      expect(people.map(({ name, conversations }) => [name, conversations.length]).sort())
        .toEqual([['Building Site 12', 4], ['Building Site 14', 4], ['Building Site 16', 6]]);
    }
  });

  it('says what can be done with each conversation', () => {
    const linkedReply = { connectorId: 'missive', generation: 1, recipient: 'dana@northwind.example', subject: 'Re: Plan', from: 'ops@studio.example' } as const;
    const way = (patch: Partial<CommsItem>) => groupCommsPeople([item({ contact: 'dana@northwind.example', channel: 'Missive', ...patch })])[0].conversations[0];
    expect(way({ linkedReply, ...waiting })).toMatchObject({ canSend: 'here', account: 'ops@studio.example' });
    expect(way({ linkedReply, state: 'archived' }).canSend).toBe('read_only');
    expect(way({ linkedReply: { ...linkedReply, connectorId: 'outlook-zoho', draftSaved: true }, ...waiting }).canSend).toBe('read_only');
    expect(way({ channel: 'Calls', waitReason: 'call' })).toMatchObject({ kind: 'call', canSend: 'read_only' });
  });

  it('cuts a long last line on a whole character', () => {
    const [dana] = groupCommsPeople([item({ contact: 'Dana Reyes', messages: [said('Dana Reyes', '👍🏽'.repeat(200))] })]);
    expect(Array.from(dana.lastLine!.text)).toHaveLength(160);
    // Throws on half a character.
    expect(encodeURIComponent(dana.lastLine!.text)).toMatch(/^%F0/);
  });
});

describe('the ID', () => {
  const whatsapp = item({ contact: 'Dana Reyes', ...chat('491700000001@s.whatsapp.net') });
  const email = item({ contact: 'dana@northwind.example', ...mail('dana@northwind.example') });
  const link = item({ contact: 'Dana Reyes', ...mail('dana@northwind.example', 'plan') });
  const rows = (...items: CommsItem[]) => groupCommsRows(items.map((entry) => readCommsRow(entry)));

  it('stays the same when new conversations arrive, and says nothing about the person', () => {
    const before = rows(whatsapp).people[0].id;
    const after = rows(whatsapp, email, link).people;
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(before);
    expect(before).not.toMatch(/dana|reyes|49170/i);
  });

  it('leads to the person from a conversation, and from an ID given out before two rows became one', () => {
    const [, emailAlone] = rows(whatsapp, email).people.sort((a, b) => a.name.localeCompare(b.name)).reverse();
    const { people, personOf } = rows(whatsapp, email, link);
    expect(findCommsPerson(people, email.id)).toMatchObject({ person: { id: people[0].id }, conversation: { itemId: email.id } });
    expect(findCommsPerson(people, `person_${email.id}`)).toEqual({ person: people[0], conversation: null });
    expect(findCommsPerson(people, people[0].id)).toEqual({ person: people[0], conversation: null });
    expect(findCommsPerson(people, 'comm_missing')).toBeNull();
    expect(personOf.get(link.id)).toBe(people[0].id);
    expect(emailAlone.id).toBeDefined();
  });

  it('is known for a replaced draft too, to a person or to a group', () => {
    const old = item({ contact: 'Dana Reyes', ...draft, state: 'archived' });
    expect(rows(whatsapp, old).personOf.get(old.id)).toBe(`person_${whatsapp.id}`);
    const crew = item({ contact: 'Launch crew', ...chat('1203630000@g.us') });
    const oldForCrew = item({ contact: 'Launch crew', ...draft, state: 'archived' });
    expect(rows(crew, oldForCrew).personOf.get(oldForCrew.id)).toBe(`person_${crew.id}`);
  });
});

it('knows a full name inside a title', () => {
  const names = (title: string, name: string) => spelledForNames(title).includes(` ${commsFullName(name)} `);
  for (const title of ['Dana Reyes', 'Reply to Dana Reyes: logo', "Dana Reyes's offer", "Dana Reyes' offer", "'Dana Reyes' offer", '“Dana Reyes”, website', 'DANA-REYES/site']) {
    expect(names(title, 'Dana Reyes'), title).toBe(true);
  }
  for (const title of ['Offer (Dana Reyes)', 'Dana Reyes - invoice', 'Dana Reyes, Ida Holm: poster', 'Northwind/Dana Reyes']) expect(names(title, 'Dana Reyes'), title).toBe(true);
  // Two names next to each other are not one.
  for (const title of ['Call Dana / Reyes Studio: invoice', 'Dana, Reyes and Ida', 'Call Dana - Reyes Studio', 'Mail for Dana (Reyes Studio)']) expect(names(title, 'Dana Reyes'), title).toBe(false);
  for (const title of ['Dana', 'Dana and Reyes', 'Jordana Reyes', 'Dana Reyeson', '']) expect(names(title, 'Dana Reyes'), title).toBe(false);
  expect(names('Angebot für Jürgen Groß', 'Juergen Gross')).toBe(false);
  expect(names('Angebot für JÜRGEN GROSS', 'Jürgen Groß')).toBe(true);
  expect(names('عرض دانا رييس', 'دانا رييس')).toBe(true);
  for (const title of ['Building Site 12: roof', 'Building Site (12): roof', 'Building Site - 12', 'Roof / Building Site #12']) expect(names(title, 'Building Site 12'), title).toBe(true);
  for (const title of ['12 Building Site: roof', 'Reply to [12] Building Site', 'Roof / 12 - Building Site']) expect(names(title, '(12) Building Site'), title).toBe(true);
  for (const title of ['Building Site 14: roof', 'Building Site: roof', 'Building Site: 12 windows', '12 / Building Site', 'Building Site 12:30', 'Building Site 12:30pm: roof', 'Building Site 12.10.', 'Building Site 12-10-2026: roof']) {
    expect(names(title, 'Building Site 12'), title).toBe(false);
  }
  // A number beside a name takes nothing from it, and joins no two names.
  for (const title of ['1042 / Dana Reyes', 'Dana Reyes (2026)']) expect(names(title, 'Dana Reyes'), title).toBe(true);
  expect(names('Call Dana (2) Reyes Studio', 'Dana Reyes')).toBe(false);
});

it('reads the day of a call from the name of its file', () => {
  const day = (sourceFile: string | null) => commsCallDay({ sourceFile });
  expect(day('meetings/2026-12-16-kickoff.md')).toBe('2026-12-16');
  expect(day('C:\\notes\\2026-12-16-kickoff.md')).toBe('2026-12-16');
  expect([day(null), day('kickoff.md'), day('2026-13-40-kickoff.md'), day('2026-12-16-week/kickoff.md')]).toEqual([null, null, null, null]);
  // Its file was copied today. The call is as old as it was.
  const call = item({ contact: 'Dana Reyes', channel: 'Calls', waitReason: 'call', sourceFile: '2026-12-02-kickoff.md', lastActivityAt: at(20) });
  const [dana] = groupCommsPeople([call, item({ contact: 'Dana Reyes', lastActivityAt: at(5), fullText: 'Hello' })]);
  expect(dana.conversations.map(({ kind, lastActivityAt }) => [kind, lastActivityAt])).toEqual([['chat', at(5)], ['call', '2026-12-02T12:00:00.000Z']]);
  // Half past midnight where the call was, still the day before in UTC. It is not ahead of now.
  const [late] = groupCommsPeople([{ ...call, lastActivityAt: '2026-12-01T19:30:00.000Z' }]);
  expect(late.lastActivityAt).toBe('2026-12-01T19:30:00.000Z');
});

it('counts people who wait by the rule of the badge', () => {
  const items = [
    item({ contact: 'Dana Reyes', ...waiting }), item({ contact: 'Dana Reyes', ...mail('dana@northwind.example'), ...waiting }),
    item({ contact: 'Lee Park', ...waiting }), item({ contact: 'Max Vogel', ...draft }),
    item({ contact: 'Ida Holm', ...mail('ida@northwind.example'), state: 'archived' }),
  ];
  const people = groupCommsPeople(items);
  expect(countCommsPeople(people)).toEqual({ waiting: 2, drafts: 1, all: 4 });
  // The page lists nobody who was put away, also when it does not hold their conversation
  expect(people.filter(({ conversations }) => conversations.every(({ archived }) => archived)).map(({ name }) => name)).toEqual(['Ida Holm']);
  expect(people.flatMap((person) => person.conversations).filter((entry) => entry.next === 'you')).toHaveLength(items.filter(isWaitingOnOperator).length);
});

it('sorts channels into groups', () => {
  expect(['WhatsApp', 'Missive', 'Zoho Mail', 'Outlook', 'Slack', 'Fathom', 'Signal'].map(normalizeChannelGroup))
    .toEqual(['WhatsApp', 'Missive', 'Email', 'Email', 'Slack', 'Calls', 'Other']);
});

it('groups 5,000 conversations quickly', () => {
  const rows = Array.from({ length: 5000 }, (_, index) => readCommsRow(item({
    contact: `Person${index % 1500} Family${index % 1500}`, ...mail(`p${index % 1500}@northwind.example`, `topic ${index}`),
  })));
  const started = performance.now();
  expect(groupCommsRows(rows).people).toHaveLength(1500);
  expect(performance.now() - started).toBeLessThan(1000);
});

it('keeps call display name safeguards while clearing Markdown marks', () => {
  const quoted = readCommsRow(item({ contact: '"Dana Reyes" <dana@northwind.example>', channel: 'Calls' }));
  expect([quoted.name, quoted.fullName]).toEqual(['Dana Reyes', 'dana reyes']);
  const emailOnly = readCommsRow(item({ contact: '<dana@northwind.example>', channel: 'Calls' }));
  expect(emailOnly.name).toBe('dana@northwind.example');
  const marked = readCommsRow(item({ contact: 'Sync with **Dana** and [Omar](https://meet.example)', channel: 'Calls' }));
  expect(marked.name).toBe('Sync with Dana and Omar');
  const long = readCommsRow(item({ contact: Array.from({ length: 40 }, (_, i) => `Person ${i + 1}`).join(', '), channel: 'Calls' }));
  expect(long.name.length).toBeLessThanOrEqual(300);
});
