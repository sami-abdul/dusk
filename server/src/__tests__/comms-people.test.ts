import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countCommsPeople, findCommsPerson } from '@dusk/shared/comms-people';
import { collectVaultComms } from '../collectors/comms.js';
import { CommsPeople } from '../comms/people.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import type { CommsAbout, CommsItem, CommsItemResponse, CommsMessage, DashboardSnapshot, WorkspaceDefinition } from '../types.js';

const workspace = (id: string): WorkspaceDefinition => ({
  id, label: id, description: '', threadTitlePatterns: [`^${id}`], commsFilePatterns: [id], trackerSources: [],
});

let dir: string;
let running: Awaited<ReturnType<typeof createApp>>;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comms-people-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  running = await createApp({
    dbPath: path.join(dir, 'inbox.sqlite'), disableTimer: true, webDistDir: path.join(dir, 'no-web-build'),
    configOverride: {
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: '', wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      workspaces: [workspace('studio'), workspace('northwind')],
    },
  });
});

afterEach(async () => {
  await running.app.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

let made = 0;
function stored(patch: Partial<CommsItem>): CommsItem {
  const minute = ++made;
  const item: CommsItem = {
    id: `comm_${minute}`, workspace: 'studio', channel: 'WhatsApp', direction: 'inbound', state: 'waiting', waitReason: 'acknowledged',
    conversationKey: `whatsapp-mac:4917000${10000 + minute}@s.whatsapp.net`, contact: 'Dana Reyes', subject: 'Dana Reyes',
    preview: 'Dana Reyes: Thanks', fullText: 'Dana Reyes: Thanks', sourceFile: null, threadId: null, threadLink: null,
    messages: [{ id: `m-${minute}`, sender: 'Dana Reyes', isOperator: false, sentAt: at(minute), text: 'Thanks' }],
    lastInboundAt: at(minute), lastActivityAt: at(minute), createdAt: at(minute), updatedAt: at(minute), ...patch,
  };
  running.store.upsertCommsItem(item);
  return item;
}
const get = async <T>(url: string) => {
  const res = await running.app.inject({ method: 'GET', url });
  return { status: res.statusCode, body: res.json() as T, cache: res.headers['cache-control'] };
};
const people = async () => (await get<DashboardSnapshot>('/api/snapshot')).body.people!;

describe('people in the snapshot', () => {
  it('groups what the vault logs hold, over WhatsApp, email and a call', () => {
    const vaultDir = path.join(dir, 'vault');
    const meetings = path.join(vaultDir, 'meetings');
    fs.mkdirSync(meetings, { recursive: true });
    const write = (name: string, text: string) => fs.writeFileSync(path.join(meetings, name), text);
    write('2026-12-18-dana-reyes-whatsapp.md', '---\ntitle: "Dana Reyes on WhatsApp, 18 December 2026"\n---\n```text\n[2026-12-18 09:00] Dana Reyes: Können wir den Termin verschieben?\n```\n');
    write('2026-12-18-launch-crew-whatsapp.md', '---\ntitle: "Launch crew on WhatsApp, 18 December 2026"\n---\n```text\n[2026-12-18 09:00] Dana Reyes: ¿Vamos mañana?\n[2026-12-18 09:05] Lee Park: Sí\n```\n');
    write('2026-12-17-studio-inbox-0900.md', '---\nsource: zoho-mail\naccount: ops@studio.example\ntitle: Team Inbox\n---\n- Sender: Dana Reyes <dana@northwind.example>\n- Subject: Invoice 7\n- Received: 2026-12-17T09:00:00Z\n\nCan you send invoice 7 again?\n');
    write('2026-12-16-call-1.md', '---\nchannel: call-recording\ntitle: Dana Reyes\n---\n# Dana Reyes\n\nWe agreed on Friday.\n');
    const { items } = collectVaultComms({
      vaultDir, operatorNames: ['Operator'], operatorEmail: 'ops@studio.example', workspaces: [workspace('studio')],
    } as unknown as Parameters<typeof collectVaultComms>[0]);
    const store = new Store(':memory:');
    for (const item of items) store.upsertCommsItem(item);
    const list = new CommsPeople(store, running.config).list();
    expect(list.map((person) => [person.kind, person.name, person.conversations.map((entry) => entry.channelGroup).sort()]).sort())
      .toEqual([['group', 'Launch crew', ['WhatsApp']], ['person', 'Dana Reyes', ['Calls', 'Email', 'WhatsApp']]]);
    const dana = list.find((person) => person.kind === 'person')!;
    expect(dana).toMatchObject({ next: 'you', lastLine: { fromYou: false, text: 'Können wir den Termin verschieben?' } });
    expect(dana.conversations.find((entry) => entry.kind === 'chat' && entry.channelGroup === 'Email')).toMatchObject({
      account: 'ops@studio.example', subject: 'Invoice 7',
    });
  });

  it('keeps an ID over new conversations and a restart, and follows every kind of write', async () => {
    const first = stored({});
    const [{ id }] = await people();
    stored({ channel: 'Email', conversationKey: 'email:ops@studio.example:plan:dana@northwind.example', state: 'needs_reply', waitReason: null });
    expect((await people()).map((person) => [person.id, person.next, person.conversations.length])).toEqual([[id, 'you', 2]]);
    const again = new Store(path.join(dir, 'inbox.sqlite'));
    expect(new CommsPeople(again, running.config).list().map((person) => person.id)).toEqual([id]);

    // Another process, a removed chat, and a name that changed.
    const other = new DatabaseSync(path.join(dir, 'inbox.sqlite'));
    other.prepare("UPDATE comms_items SET state = 'waiting', wait_reason = 'acknowledged' WHERE channel = 'Email'").run();
    other.close();
    expect((await people())[0].next).toBe('none');
    running.store.deleteCommsByConversationPrefix('email:', new Set());
    expect((await people())[0].conversations).toHaveLength(1);
    running.store.upsertCommsItem({ ...first, contact: 'Dana R. Reyes' });
    expect((await people()).map((person) => [person.id, person.name])).toEqual([[id, 'Dana R. Reyes']]);
  });

  it('says since when they wait: their oldest open message, not the last reminder', async () => {
    const say = (minute: number, text: string, isOperator = false) =>
      ({ id: `w-${minute}`, sender: isOperator ? 'Operator' : 'Dana Reyes', isOperator, sentAt: at(minute), text });
    const wait = async (...messages: ReturnType<typeof say>[]) => {
      const item = stored({ contact: `Person${made} Family`, state: 'needs_reply', waitReason: null, messages });
      return findCommsPerson(await people(), item.id)!.person.waitingSince;
    };
    expect(await wait(say(1, 'Can you send the plan?'), say(9, 'Hello? Any news?'))).toBe(at(1));
    expect(await wait(say(1, 'Can you send the plan?'), say(2, 'Sent it now.', true), say(3, 'Thanks!'), say(5, 'Bitte schick mir noch die Rechnung.')))
      .toBe(at(5));
    expect(await wait(say(1, 'Hola'), say(2, 'Hola, dime', true), say(6, 'Necesito la factura'), say(8, 'Gracias'))).toBe(at(6));
    // What they said without asking counts too, until it is answered or taken back.
    expect(await wait(say(1, 'The login is broken.'), say(9, 'Any update?'))).toBe(at(1));
    expect(await wait(say(1, 'The login is broken.'), say(2, 'Fixed now.', true), say(9, 'Can you send the invoice?'))).toBe(at(9));
    expect(await wait(say(1, 'The login is broken.'), say(2, 'Never mind, it works again.'), say(9, 'Can you send the invoice?'))).toBe(at(9));
  });

  it('does not count a teammate\'s words as something you owe an answer', async () => {
    running.config.workspaces[0].teamMemberNames = ['Lee Park'];
    const say = (minute: number, sender: string, text: string) => ({ id: `t-${minute}`, sender, isOperator: false, sentAt: at(minute), text });
    const messages = [say(1, 'Lee Park', 'Der Plan ging am Montag raus.'), say(5, 'Dana Reyes', 'Wir brauchen auch noch die Rechnung.')];
    const item = stored({ state: 'needs_reply', waitReason: null, conversationKey: 'whatsapp:dana-reyes', messages });
    expect(findCommsPerson(await people(), item.id)!.person).toMatchObject({ kind: 'person', waitingSince: at(5) });

    // A question a teammate left in a shared inbox waits too, but not since then for the person.
    const asked = { ...say(1, 'Lee Park', 'Operator, can you approve the budget?'), external: false };
    const missive = async (...own: CommsMessage[]) => {
      const { id } = stored({ contact: `Person${made} Family`, channel: 'Missive', conversationKey: null, state: 'needs_reply', waitReason: null, messages: own });
      return findCommsPerson(await people(), id)!.person;
    };
    expect((await missive(asked, { ...say(5, 'Dana Reyes', 'The login is broken.'), external: true })).waitingSince).toBe(at(5));
    expect((await missive({ ...say(1, 'Dana Reyes', 'Thanks!'), external: true }, { ...asked, sentAt: at(3) })).waitingSince).toBe(at(3));
    // What a machine posted is named as such.
    expect(await missive({ ...say(1, 'Dana Reyes', 'The login is broken.'), external: true }, { ...say(2, 'no-reply@tracker.example', 'Issue 7 was opened'), external: true }))
      .toMatchObject({ kind: 'person', waitingSince: at(1), lastLine: { sender: 'no-reply@tracker.example' } });
  });

  it('says anew what waits once it knows another name of the person', async () => {
    const say = (minute: number, text: string) => ({ id: `n-${minute}`, sender: 'Dana Reyes', isOperator: false, sentAt: at(minute), text });
    const item = stored({ state: 'needs_reply', waitReason: null, messages: [say(1, 'Thanks Robin Hale'), say(5, 'Can you send the plan?')] });
    const since = async () => findCommsPerson(await people(), item.id)!.person.waitingSince;
    expect(await since()).toBe(at(1));
    running.config.me = { names: ['Robin Hale'], addresses: [], said: {} };
    expect(await since()).toBe(at(5));
  });

  it('sends the newest conversations of a person who has many, and all that wait', async () => {
    const slack = (patch: Partial<CommsItem> = {}) =>
      stored({ channel: 'Slack', conversationKey: 'D100', contact: 'dana', subject: 'Direct message', ...patch });
    const first = slack();
    const waits = slack({ state: 'needs_reply', waitReason: null });
    for (let index = 0; index < 30; index++) slack();
    const [dana] = await people();
    expect([dana.conversations.length, dana.olderConversations, dana.next]).toEqual([11, 21, 'you']);
    expect(findCommsPerson([dana], waits.id)?.conversation).toMatchObject({ next: 'you' });
    // The rest is there on request.
    expect(findCommsPerson([dana], first.id)?.conversation).toBeUndefined();
    const { person } = (await get<CommsItemResponse>(`/api/comms/items/${dana.id}`)).body;
    expect([person!.id, person!.conversations.length]).toEqual([dana.id, 32]);
  });

  it('reads everything again after a read that failed', () => {
    stored({});
    const index = new CommsPeople(running.store, running.config);
    const read = vi.spyOn(running.store, 'readCommsInOrder').mockImplementationOnce(() => { throw new Error('busy'); });
    expect(() => index.list()).toThrow('busy');
    expect(index.list()).toHaveLength(1);
    read.mockRestore();
  });

  it('is right again after a transaction that did not go through', async () => {
    stored({});
    expect(await people()).toHaveLength(1);
    expect(() => running.store.transaction(() => {
      stored({ contact: 'Lee Park' });
      expect(running.sync.people.list()).toHaveLength(2);
      throw new Error('stop');
    })).toThrow('stop');
    expect(await people()).toHaveLength(1);
  });

  it('lists everyone who waits, also when the conversations are cut', async () => {
    for (let index = 0; index < 560; index++) {
      stored({ contact: `Person${index} Family`, ...(index < 5 ? { state: 'needs_reply', waitReason: null } : {}) });
    }
    const snapshot = (await get<DashboardSnapshot>('/api/snapshot')).body;
    expect(snapshot.comms).toHaveLength(85);
    expect(countCommsPeople(snapshot.people!)).toEqual({ waiting: 5, drafts: 0, all: 505 });
    expect(snapshot.counts.commsActionableByWorkspace).toEqual({ studio: 5 });
  });

  it('leaves out hidden workspaces', async () => {
    stored({});
    const hidden = stored({ contact: 'Lee Park', workspace: 'northwind' });
    await running.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'northwind', hidden: true } });
    expect((await people()).map((person) => person.name)).toEqual(['Dana Reyes']);
    expect((await get(`/api/comms/items/${hidden.id}`)).status).toBe(404);
  });
});

describe('one stored conversation', () => {
  it('comes with its person, also when the snapshot leaves it out or it is a replaced draft', async () => {
    const chat = stored({});
    const old = stored({ direction: 'outbound_draft', state: 'archived', conversationKey: null, threadId: 'thread-1' });
    const linked = stored({ id: `linked:slack:${'a'.repeat(64)}`, channel: 'Slack', conversationKey: 'C100', subject: '#launch' });
    const list = await people();
    const dana = findCommsPerson(list, chat.id)!.person;
    for (const [item, person] of [[chat, dana], [old, dana], [linked, findCommsPerson(list, linked.id)!.person]] as const) {
      const { status, body, cache } = await get<CommsItemResponse>(`/api/comms/items/${encodeURIComponent(item.id)}`);
      expect([status, body.item.id, body.person, cache]).toEqual([200, item.id, person, 'private, no-store']);
      // An ID a page kept from before this conversation joined the person.
      expect((await get<CommsItemResponse>(`/api/comms/items/${encodeURIComponent(`person_${item.id}`)}`)).body.person).toEqual(person);
    }
    const alone = stored({ contact: 'Max Vogel', direction: 'outbound_draft', state: 'archived', conversationKey: null });
    expect((await get<CommsItemResponse>(`/api/comms/items/${alone.id}`)).body.person).toBeNull();
    expect((await get('/api/comms/items/comm_missing')).status).toBe(404);
  });
});

describe('what Dusk knows about a person', () => {
  const about = (id: string) => get<CommsAbout>(`/api/comms/people/${encodeURIComponent(id)}/about`);

  it('comes for the person and for each of their conversations, and never for a hidden workspace', async () => {
    const ask = { state: 'needs_reply', waitReason: null, messages: [{ id: 'm-ask', sender: 'Dana Reyes', isOperator: false, sentAt: at(3), text: 'Kommt das Logo heute?' }] } as const;
    const chat = stored({ ...ask, messages: [...ask.messages] });
    const mail = stored({ channel: 'Email', conversationKey: 'email:ops@studio.example:plan:dana@northwind.example' });
    const { person } = findCommsPerson(await people(), chat.id)!;
    const { status, body, cache } = await about(person.id);
    expect([status, cache]).toEqual([200, 'private, no-store']);
    expect(body).toMatchObject({
      personId: person.id, status: { line: 'They asked: “Kommt das Logo heute?” You have not answered.', since: at(3) },
      waitingOnYou: [{ text: 'Kommt das Logo heute?', itemId: chat.id, messageId: 'm-ask' }],
    });
    for (const id of [chat.id, mail.id, `person_${mail.id}`]) expect((await about(id)).body).toEqual(body);

    expect(await about('person_comm_missing')).toMatchObject({ status: 404, body: { error: 'This person is no longer in Comms.' } });
    await running.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'studio', hidden: true } });
    expect((await about(person.id)).status).toBe(404);
  });
});
