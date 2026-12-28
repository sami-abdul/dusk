import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bench, connect, item, look, MINUTE, start, wait, zoho } from './fakes/zoho-bench.js';
import type { FakeMail } from './fakes/zoho.js';

const OWN = 'kim@northwind.example';
const workspace = (id: string) => ({ id, label: id, description: '', threadTitlePatterns: [`^${id}`], commsFilePatterns: [id], trackerSources: [] });
let vaultDir: string;

beforeEach(async () => {
  vaultDir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'dusk-notes-'));
  fs.mkdirSync(path.join(vaultDir, 'meetings'));
  await start({ configOverride: { vaultDir, operatorNames: ['Kim Reyes'], workspaces: [{ ...workspace('desk'), fallback: true }, workspace('studio'), workspace('harbour')] } });
  // The first look at a vault asks about nothing old, so it happens before the mails come.
  await bench.sync.syncNow(true);
});
afterEach(() => fs.rmSync(vaultDir, { recursive: true, force: true }));

let count = 0;
/** What the other program writes about a mail, with the client in the name of the file. */
const note = (mail: FakeMail, { ids = true, thread = false, account = OWN, client = 'studio', sender = `Dana Reyes <${mail.from}>`, at = mail.at } = {}) => {
  const day = new Date(at).toISOString();
  fs.writeFileSync(path.join(vaultDir, 'meetings', `${day.slice(0, 10)}-${client}-inbox-${++count}.md`),
    `---\nsource: zoho-mail\naccount: ${account}\ntitle: ${mail.subject}\n---\n- Sender: ${sender}\n- To: ${account}\n- Subject: ${mail.subject}\n- Received: ${day}\n` +
    `${ids ? `- Message ID: ${mail.id}\n` : ''}${thread ? `- Thread ID: ${mail.thread}\n` : ''}\nCould you confirm the date of the review?\n`);
};
const readNotes = async () => {
  wait(MINUTE);
  await bench.sync.syncNow(true);
};
const connected = async () => {
  expect(await connect()).toMatchObject({ status: 200 });
  await bench.sync.accountChanged('zoho-mail');
};
/** The mails in Comms: from the mailbox or from a note, with their workspace and what they wait for. */
const rows = () => bench.store.listComms().filter(({ channel }) => channel === 'Email')
  .map(({ id, workspace: place, state }) => `${id.startsWith('linked:') ? 'mailbox' : 'note'} ${place} ${state}`).sort();

describe('A mail that stands in the mailbox and in the notes', () => {
  it('stands there once, with the client of its note, whichever came first', async () => {
    const first = zoho.mail({ subject: 'Plan' });
    note(first);
    await readNotes();
    expect(rows()).toEqual(['note studio needs_reply']);
    await connected();
    expect(rows()).toEqual(['mailbox studio needs_reply']);
    const second = zoho.mail({ subject: 'Logo' });
    await look();
    expect(rows()).toEqual(['mailbox desk needs_reply', 'mailbox studio needs_reply']);
    note(second, { client: 'harbour' });
    await readNotes();
    expect(rows()).toEqual(['mailbox harbour needs_reply', 'mailbox studio needs_reply']);
    expect(bench.store.listCards('open').filter(({ metadata }) => metadata.commsId === item(second).id).map((card) => card.workspace)).toEqual(['harbour']);
    // Both stay there, also when the note goes.
    fs.rmSync(path.join(vaultDir, 'meetings'), { recursive: true });
    fs.mkdirSync(path.join(vaultDir, 'meetings'));
    await readNotes();
    await look();
    expect(rows()).toEqual(['mailbox harbour needs_reply', 'mailbox studio needs_reply']);
  });

  it('is the same without an ID when sender and time are the same, to the millisecond', async () => {
    await connected();
    const mail = zoho.mail({ subject: 'Plan', at: Date.now() + 123 });
    wait(MINUTE);
    await look();
    note(mail, { ids: false });
    await readNotes();
    expect(rows()).toEqual(['mailbox studio needs_reply']);
  });

  it.each([
    ['another time', { ids: false, at: Date.parse('2026-12-28T09:00:00.001Z') }],
    ['another sender', { ids: false, sender: 'Robin Hale <robin@studio.example>' }],
    ['another mailbox', { account: 'ops@studio.example' }],
  ])('is another mail with %s, though the subject is the same', async (_name, over) => {
    await connected();
    const mail = zoho.mail({ subject: 'Plan', at: Date.parse('2026-12-28T09:00:00.000Z') });
    await look();
    note(mail, over);
    await readNotes();
    expect(rows()).toEqual(['mailbox desk needs_reply', 'note studio needs_reply']);
  });

  it.each([
    ['another note names the other one', true],
    ['nobody knows which', false],
  ])('stands for itself without an ID when two mails came at that time and %s', async (_name, ids) => {
    await connected();
    const [first, second] = [zoho.mail({ subject: 'Planning' }), zoho.mail({ subject: 'Accounts' })];
    await look();
    note(first, { ids });
    note(second, { ids: false, client: 'harbour' });
    await readNotes();
    await look();
    expect([item(first).workspace, item(second).workspace]).toEqual([ids ? 'studio' : 'desk', 'desk']);
    expect(rows()).toContain('note harbour needs_reply');
  });

  it('is another mail with another ID, though sender and time are the same', async () => {
    await connected();
    const mail = zoho.mail({ subject: 'Plan' });
    await look();
    note({ ...mail, id: '1700000999999' });
    await readNotes();
    expect(rows()).toEqual(['mailbox desk needs_reply', 'note studio needs_reply']);
  });

  it('takes the place of the note of an older mail in the same conversation', async () => {
    await connected();
    const first = zoho.mail({ subject: 'Plan', thread: '8330001' });
    note(first, { thread: true });
    await readNotes();
    const second = zoho.mail({ subject: 'Re: Plan', thread: '8330001' });
    await look();
    await readNotes();
    expect(item(second)).toMatchObject({ workspace: 'studio', state: 'needs_reply' });
    // The first one waits no more, and the note is gone.
    expect(rows()).toEqual(['mailbox studio needs_reply', 'mailbox studio waiting']);
  });

  it('stays where its note stands when the person chose other groups for the account', async () => {
    await connected();
    const mail = zoho.mail({ subject: 'Plan' });
    note(mail);
    await readNotes();
    const plain = zoho.mail({ subject: 'Not noted' });
    await look();
    const res = await bench.app.inject({ method: 'PATCH', url: '/api/connectors/zoho-mail/routing', payload: { mode: 'selected', workspaceIds: ['harbour'] } });
    expect(res.statusCode, res.body).toBe(200);
    await look();
    expect([item(mail).workspace, item(plain).workspace]).toEqual(['studio', 'harbour']);
  });

  it('stays there when its whole text comes after its first lines, though the note is gone', async () => {
    zoho.marks = true;
    zoho.mail({ subject: 'Tried' });
    const mail = zoho.mail({ subject: 'Plan', at: Date.now() - MINUTE });
    await connected();
    expect(item(mail).linkedReply?.firstLines).toBe(true);
    note(mail);
    await readNotes();
    fs.rmSync(path.join(vaultDir, 'meetings'), { recursive: true });
    fs.mkdirSync(path.join(vaultDir, 'meetings'));
    await readNotes();
    // A day later Zoho leaves the tried mail unread, and the short one becomes whole.
    zoho.marks = false;
    zoho.mail({ subject: 'The next day', at: Date.now() + 25 * 60 * MINUTE });
    await look(25 * 60 * MINUTE);
    await look();
    expect(item(mail).linkedReply?.firstLines).toBeUndefined();
    expect(item(mail).workspace).toBe('studio');
  });

  it('is closed here too when the person had put the note away', async () => {
    const mail = zoho.mail({ subject: 'Plan' });
    note(mail);
    await readNotes();
    const [{ id }] = bench.store.listComms().filter(({ channel }) => channel === 'Email');
    bench.store.updateCommsState(id, 'archived');
    await connected();
    await look();
    await readNotes();
    expect(rows()).toEqual(['mailbox studio archived']);
  });

  it('stands for itself again after a Disconnect', async () => {
    await connected();
    note(zoho.mail({ subject: 'Plan' }));
    await look();
    await readNotes();
    expect(rows()).toEqual(['mailbox studio needs_reply']);
    await bench.disconnect('zoho-mail');
    await readNotes();
    expect(rows().filter((row) => row.endsWith('needs_reply'))).toEqual(['note studio needs_reply']);
  });

  it('does not wait again in the notes after it was answered in Zoho', async () => {
    await connected();
    const mail = zoho.mail({ subject: 'Plan' });
    await look();
    zoho.answer(mail, { at: Date.now() + 1000 });
    wait(MINUTE);
    await look();
    note(mail);
    await readNotes();
    expect(rows().filter((row) => row.endsWith('needs_reply'))).toEqual([]);
  });
});
