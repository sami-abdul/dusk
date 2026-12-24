import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyStoredCommsItem, collectVaultComms, isOperatorSender, withOwnMessages } from '../collectors/comms.js';
import { signedInAs, WhoIsMe } from '../comms/me.js';
import { markOwnMessages, namesOf, type Me, type Who } from '../comms/own-messages.js';
import { apiKeyVerdict, mailboxOwner } from '../connectors/api-keys.js';
import { ConnectorStore } from '../connectors/store.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { collectLinkedAccounts } from '../linked-accounts/feed.js';
import type { WhatsAppMacAdapter } from '../adapters/whatsapp-mac.js';
import type { CommsItem, CommsMessage, DashboardSnapshot, MyNameResponse, RuntimeConfig, WorkspaceDefinition } from '../types.js';
import { WhatsAppIntake } from '../whatsapp/intake.js';

/** Robin Hale is the person, Dana Reyes a client, Lee Park a colleague. */
const workspace: WorkspaceDefinition = { id: 'studio', label: 'Studio', description: '', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [] };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

let made = 0;
const say = (sender: string, text = 'Can you send the plan?', patch: Partial<CommsMessage> = {}): CommsMessage =>
  ({ id: `m${++made}`, sender, isOperator: false, sentAt: at(made), text, ...patch });
const nobody: Me = { names: [], addresses: [], said: {} };
const known = (patch: Partial<Who> = {}): Who => ({ operatorNames: ['me', 'you', 'Robin', 'Robin Hale'], me: nobody, ...patch });
const theirs = (messages: CommsMessage[], who = known(), channel = 'WhatsApp') =>
  markOwnMessages(messages, who, channel).filter(({ isOperator }) => isOperator).map(({ sender }) => sender);

function conversation(messages: CommsMessage[], patch: Partial<CommsItem> = {}): CommsItem {
  const n = ++made;
  const last = messages.at(-1)!;
  return {
    id: `comm_${n}`, workspace: 'studio', channel: 'Missive', direction: 'inbound', state: 'needs_reply', waitReason: null, conversationKey: `missive:${n}`,
    contact: 'Northwind', subject: 'Northwind', preview: `${last.sender}: ${last.text}`, fullText: last.text, messages, sourceFile: `2026-12-01-northwind-${n}.md`,
    threadId: null, threadLink: null, sourceMessageId: last.id, lastInboundAt: last.sentAt, lastActivityAt: last.sentAt, createdAt: at(0), updatedAt: last.sentAt!, ...patch,
  };
}

describe('whose message it is', () => {
  it('takes a longer name for the person when it begins with their full name', () => {
    expect(theirs([say('Dana Reyes'), say('Robin Hale Moreno')])).toEqual(['Robin Hale Moreno']);
    expect(theirs([say('Dana Reyes'), say('Robin Hale Moreno (Studio)')])).toEqual(['Robin Hale Moreno (Studio)']);
    expect(theirs([say('Dana Reyes'), say('Hale, Robin')], known(), 'Email')).toEqual(['Hale, Robin']);
    expect(theirs([say('Dana Reyes'), say('Robin P. Hale')])).toEqual(['Robin P. Hale']);
  });

  it('never takes one word for a name', () => {
    expect(theirs([say('Robin Park'), say('Robina Hale'), say('Hale')])).toEqual([]);
    expect(theirs([say('Robin Moreno')], known({ operatorNames: ['Robin'] }))).toEqual([]);
  });

  it('takes nobody when two could be the person', () => {
    expect(theirs([say('Robin Hale Moreno'), say('Robin Hale Lopez')])).toEqual([]);
    const own = say('Robin Hale', 'Sent it.', { isOperator: true });
    expect(theirs([own, say('Robin Hale Moreno')])).toEqual(['Robin Hale']);
    // A file that calls the person "You" does so everywhere. The other one is a relative.
    expect(theirs([say('You', 'Hi', { isOperator: true }), say('Robin Hale Moreno')])).toEqual(['You']);
  });

  it('tells the person from somebody whose name differs only by a number', () => {
    const who = known({ operatorNames: ['me', 'you', 'Building Site 12'] });
    expect(theirs([say('Building Site 14'), say('Building Site (12)')], who)).toEqual(['Building Site (12)']);
    // A longer name can be theirs, and a number makes it somebody else's.
    expect(theirs([say('Robin Hale 2')])).toEqual([]);
    expect(theirs([say('Robin Hale 2'), say('Robin Hale Moreno')])).toEqual(['Robin Hale Moreno']);
    // So does the reader of a log, which knows a label by its brackets.
    const labelled = ['Robin Hale (Design)', 'Robin Hale [ext]', 'Robin Hale (+49 170 0000001)', 'Robin Hale (14:30)', 'Robin Hale (17.12.)'];
    expect([...labelled, 'Robin Hale (2)', 'Robin Hale [2]'].filter((sender) => isOperatorSender(sender, ['Robin Hale']))).toEqual(labelled);
  });

  it('takes a longer name for nobody on a mail, which has an address and comes alone', () => {
    expect(theirs([say('Robin Hale Moreno <robin@agency.example>'), say('Robin Hale Moreno')], known(), 'Email')).toEqual([]);
    expect(theirs([say('Robin Hale <robin@agency.example>'), say('Robin Hale Moreno')], known(), 'Email')).toEqual(['Robin Hale <robin@agency.example>']);
  });

  it('takes no mark from another name because of what the person said about a nickname', () => {
    const said = (name: string) => known({ me: { ...nobody, said: { [name.toLowerCase()]: { name, mine: true } } } });
    expect(theirs([say('Rob H.'), say('Robin Hale Moreno')], said('Rob H.'))).toEqual(['Rob H.', 'Robin Hale Moreno']);
    // Of two that could be the person, their word on one says who the other is not.
    expect(theirs([say('Robin Hale Moreno'), say('Robin Hale Lopez')], said('Robin Hale Moreno'))).toEqual(['Robin Hale Moreno']);
  });

  it('takes none either because of the name on a mailbox of theirs', () => {
    const who = known({ me: { ...nobody, addresses: ['robin@agency.example'] } });
    const mail = (sender: string, address: string) => say(sender, 'Hello', { external: true, address });
    expect(theirs([mail('Studio Desk', 'robin@agency.example'), mail('Robin Hale Moreno', 'robin@home.example')], who, 'Missive')).toEqual(['Studio Desk', 'Robin Hale Moreno']);
    expect(theirs([mail('Robin Hale', 'robin@agency.example'), mail('Robin Hale Moreno', 'moreno@northwind.example')], who, 'Missive')).toEqual(['Robin Hale']);
  });

  it('takes nobody by name where the tool is signed in as the person', () => {
    const who = known({ me: { names: ['Robin Hale'], addresses: ['robin@agency.example'], said: { rob: { name: 'Rob', mine: true } } } });
    const messages = [say('Robin Hale'), say('Robin Hale Moreno'), say('R. H. <robin@agency.example>'), say('Rob')];
    const sides = (patch: Partial<CommsItem>) => withOwnMessages(conversation(messages, patch), { ...who, workspaces: [workspace] }).messages!.map(({ isOperator }) => isOperator);
    expect(sides({ linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Dana Reyes', subject: 'x' } })).toEqual([false, false, true, true]);
    expect(sides({ channel: 'WhatsApp', conversationKey: 'whatsapp-mac:49170@s.whatsapp.net' })).toEqual([false, false, true, true]);
    expect(sides({ channel: 'WhatsApp' })).toEqual([true, false, true, true]);
  });

  it('keeps the name on the comments of a shared inbox apart from the one on its mails', () => {
    const mail = say('Robin Hale', 'Here is the plan.', { isOperator: true, external: true });
    const comment = say('Robin Hale Moreno', 'I sent the plan.', { external: false });
    expect(theirs([mail, comment, say('Lee Park', 'Good.', { external: false })], known(), 'Missive')).toEqual(['Robin Hale', 'Robin Hale Moreno']);
  });

  it('lets the address from the settings decide about mail, and an account only add', () => {
    const mail = (address?: string) => say('Robin Hale Moreno', 'Hello', { external: true, ...(address ? { address } : {}) });
    const settings = known({ operatorEmail: 'robin@studio.example' });
    expect(theirs([mail('robin@agency.example')], settings, 'Missive')).toEqual([]);
    expect(theirs([say('Robin Hale Moreno <robin@agency.example>')], settings, 'Email')).toEqual([]);
    // One without an address, or stored before it was kept with it.
    expect(theirs([mail()], settings, 'Missive')).toEqual([]);
    expect(theirs([say('Hale, Robin')], settings, 'Email')).toEqual([]);
    expect(theirs([mail('robin@agency.example')], known(), 'Missive')).toEqual(['Robin Hale Moreno']);

    // A row from before Dusk knew who wrote it.
    expect(theirs([mail('Robin@Studio.example'), say('Desk <robin@studio.example>')], settings, 'Missive')).toEqual(['Robin Hale Moreno', 'Desk <robin@studio.example>']);

    const signedIn = known({ operatorNames: ['me', 'you'], me: { ...nobody, addresses: ['robin@agency.example'], names: ['Robin Hale'] } });
    expect(theirs([say('R. H. <Robin@Agency.example>'), say('Dana Reyes <dana@northwind.example>')], signedIn, 'Email')).toEqual(['R. H. <Robin@Agency.example>']);
    expect(theirs([mail('robin@agency.example')], { ...settings, me: signedIn.me }, 'Missive')).toEqual(['Robin Hale Moreno']);
    expect(theirs([say('Robin Hale'), say('Dana Reyes')], signedIn)).toEqual(['Robin Hale']);
  });

  it('does not take what a machine writes about the person for their words', () => {
    expect(theirs([say('Robin Hale via Tracker'), say('Robin Hale <notifications@tracker.example>'), say('Robin Hale Moreno', 'Digest', { automatedEvidence: true })])).toEqual([]);
  });

  it('follows what the person said about a name, and takes its own marks back', () => {
    const said = (name: string, mine: boolean) => known({ me: { ...nobody, said: { [name.toLowerCase()]: { name, mine } } } });
    const messages = [say('Dana Reyes'), say('Rob'), say('Robin Hale Moreno'), say('You', 'Hi', { isOperator: true })];
    const marked = markOwnMessages(messages, said('Rob', true), 'WhatsApp');
    expect(marked.map(({ isOperator, knownBy }) => [isOperator, knownBy])).toEqual([[false, undefined], [true, 'name'], [false, undefined], [true, undefined]]);
    expect(theirs(marked)).toEqual(['You']);
    expect(theirs([messages[2]])).toEqual(['Robin Hale Moreno']);
    expect(theirs([messages[2]], said('Robin Hale Moreno', false))).toEqual([]);
    // Somebody else can have the name on their own mail too. Its address still says whose it is.
    const mails = [say('Robin Hale', 'Hello', { external: true, address: 'robin@agency.example' }), say('Robin Hale', 'Hello', { external: true, address: 'hale@northwind.example' })];
    const mailbox = known({ me: { ...said('Robin Hale', false).me!, addresses: ['robin@agency.example'] } });
    expect(markOwnMessages(mails, mailbox, 'Missive').map(({ isOperator }) => isOperator)).toEqual([true, false]);

    // The same for the address of an account that is disconnected.
    const account = known({ me: { ...nobody, addresses: ['robin@agency.example'] } });
    const byAddress = markOwnMessages([say('Studio Desk <robin@agency.example>')], account, 'Email');
    expect(byAddress).toMatchObject([{ isOperator: true, knownBy: 'address' }]);
    expect(theirs(byAddress, account, 'Email')).toHaveLength(1);
    expect(theirs(byAddress, known(), 'Email')).toEqual([]);
  });
});

describe('a message in a group that is for somebody else', () => {
  const waits = (text: string, who: Who) =>
    classifyStoredCommsItem(conversation([say('Dana Reyes', text, { speaksTo: 'others' })], { channel: 'WhatsApp' }), namesOf(who)).state === 'needs_reply';
  const learned = (names: readonly string[], ...said: string[]): Who =>
    ({ operatorNames: [], me: { names, addresses: [], said: Object.fromEntries(said.map((name) => [name.toLowerCase(), { name, mine: true }])) } });

  it('is for the person too when it names them, whether by an account or by what they said is theirs', () => {
    for (const who of [learned(['Robin Hale']), learned([], 'Robin'), learned([], 'Robin H.'), learned([], 'Robin Hale (Studio)')]) {
      expect(waits('Thanks Riley! Robin, can you send the plan?', who)).toBe(true);
      expect(waits('Riley, can you send the plan?', who)).toBe(false);
    }
  });

  it('names nobody with a word that only stands beside a name', () => {
    const accounts = signedInAs([{ accountLabel: null, authMode: null, metadata: { me: { name: 'Robin Hale - Design', address: null } } }]).names;
    for (const who of [learned(accounts), learned([], 'The Boss'), learned([], 'Robin Hale (Design)'), learned([], 'Design Team')]) {
      expect(waits('Riley, can you send the design to the boss?', who)).toBe(false);
    }
    expect(waits('Riley, kannst du den Plan von Dana schicken?', learned(['Robin von Hale']))).toBe(false);
    // A number is a part of the name, and stands in many other sentences.
    const office = learned([], 'Building Site (120)');
    expect(['Riley, can you send 120 of them?', 'Riley and Building Site 120, can you send the plan?'].map((text) => waits(text, office))).toEqual([false, true]);
  });
});

describe('what the signed-in tools say', () => {
  it('learns full names and addresses, and no single word', () => {
    expect(signedInAs([
      { accountLabel: 'robin@studio.example', authMode: 'api_key', metadata: { me: { name: 'Robin Hale', address: 'robin@studio.example' } } },
      { accountLabel: 'robinhale on Northwind Studio', authMode: 'api_key', metadata: {} },
      { accountLabel: 'Robin Hale Moreno, Northwind', authMode: 'remote_oauth', metadata: {} },
      { accountLabel: 'Robin, Northwind', authMode: 'remote_oauth', metadata: { me: { name: 'Support Team', address: null } } },
      { accountLabel: null, authMode: null, metadata: {} },
    ])).toEqual({ names: ['Robin Hale', 'Robin Hale Moreno'], addresses: ['robin@studio.example'] });
  });

  it('learns a name as a directory writes it, without the label behind it', () => {
    const names = (name: string) => signedInAs([{ accountLabel: null, authMode: null, metadata: { me: { name, address: null } } }]).names;
    expect([names('Hale, Robin'), names('Robin Hale (Design)'), names('Robin Hale - Design')]).toEqual([['Robin Hale'], ['Robin Hale'], ['Robin Hale']]);
    expect(theirs([say('Dana Reyes'), say('Robin Hale')], { operatorNames: [], me: { ...nobody, names: names('Hale, Robin') } })).toEqual(['Robin Hale']);
  });

  it('reads both from the answer to a check that is made anyway', () => {
    const owner = (id: string, body: unknown) => {
      const verdict = apiKeyVerdict(id, { status: 200, body: JSON.stringify(body) }, {});
      return verdict.ok ? [verdict.account, verdict.me] : null;
    };
    const me = { name: 'Robin Hale', address: 'robin@studio.example' };
    expect(owner('missive', { users: [{ name: 'Lee Park', email: 'lee@studio.example' }, { me: true, name: 'Robin Hale', email: 'robin@studio.example' }] })).toEqual([me.address, me]);
    expect(owner('missive', { users: [] })).toEqual([null, { name: null, address: null }]);
    expect(owner('linear', { data: { viewer: { name: 'Robin Hale', email: 'robin@studio.example' } } })).toEqual([me.address, me]);
    expect(owner('jira', { displayName: 'Robin Hale', emailAddress: 'robin@studio.example' })).toEqual([me.address, me]);
    expect(owner('github', { login: 'robinhale', name: 'Robin Hale', email: null })).toEqual(['robinhale', { ...me, address: null }]);
    expect(owner('slack', { ok: true, user: 'robin', team: 'Studio' })).toEqual(['robin on Studio', null]);
    expect(mailboxOwner(JSON.stringify({ displayName: 'Robin Hale', mail: null, userPrincipalName: 'robin@studio.example' }))).toEqual(me);
    expect(mailboxOwner('not json')).toEqual({ name: null, address: null });
  });
});

describe('what is stored', () => {
  const config = (patch: Partial<RuntimeConfig> = {}) => ({ operatorNames: ['Robin', 'Robin Hale'], operatorEmail: '', workspaces: [workspace], ...patch }) as RuntimeConfig;
  const mail = { external: true };

  it('is repaired once: their own words wait for nothing, and what was put away stays away', () => {
    const store = new Store(':memory:');
    const answered = conversation([say('Dana Reyes', 'Can you send the plan?', mail), say('Robin Hale Moreno', 'Sent it. Can you check the numbers?', mail)]);
    const asked = conversation([say('Robin Hale Moreno', 'Shall we start on Monday?', mail), say('Dana Reyes', 'Yes. Can you send the plan?', mail)]);
    const away = conversation([say('Dana Reyes', 'Can you send the logo?', mail), say('Robin Hale Moreno', 'Which one do you want?', mail)]);
    for (const item of [answered, asked, away]) store.upsertCommsItem(item);
    store.updateCommsState(away.id, 'archived');
    const me = new WhoIsMe(store, config(), () => []);
    me.refresh();

    const own = (id: string) => store.getCommsById(id)!.messages!.map(({ isOperator }) => isOperator);
    expect([own(answered.id), own(asked.id), own(away.id)]).toEqual([[false, true], [true, false], [false, true]]);
    expect(store.getCommsById(answered.id)).toMatchObject({
      direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied', sourceMessageId: answered.messages![0].id, lastInboundAt: answered.messages![0].sentAt,
    });
    expect(store.getCommsById(asked.id)).toMatchObject({ direction: 'inbound', state: 'needs_reply' });
    expect(store.getCommsById(away.id)!.state).toBe('archived');
    // The next read of the same files has the same marks, so it brings nothing back.
    for (const item of [answered, asked, away]) store.upsertCommsItem(withOwnMessages(item, config()));
    expect([answered, asked, away].map(({ id }) => store.getCommsById(id)!.state)).toEqual(['waiting', 'needs_reply', 'archived']);

    const repair = vi.spyOn(store, 'repairOwnMessages');
    me.refresh();
    expect(repair).not.toHaveBeenCalled();
    me.say('Dana Reyes', null);
    expect(repair).not.toHaveBeenCalled();
  });

  it('gives a message back that an older version took for theirs, because the names differ only by a number', () => {
    const store = new Store(':memory:');
    const who = config({ operatorNames: ['Building Site 12'], me: nobody });
    const taken = conversation([say('Building Site 14', 'Can you send the plan?', { isOperator: true, knownBy: 'name' })], { channel: 'WhatsApp', state: 'waiting', direction: 'waiting_external', waitReason: 'operator_replied' });
    store.upsertCommsItem(taken);
    // What the version before this one wrote down once it had marked everything.
    store.setMeta('comms_marked_for', JSON.stringify([1, who.operatorNames, who.operatorEmail, nobody]));
    new WhoIsMe(store, who, () => []).refresh();
    expect(store.getCommsById(taken.id)).toMatchObject({ state: 'needs_reply', messages: [{ isOperator: false }] });
  });

  it('keeps an answered question settled when the newest message turns out to be their own', () => {
    const store = new Store(':memory:');
    const item = conversation([say('Dana Reyes', 'Can you send the plan?', mail), say('Robin Hale Moreno', 'Which one do you want?', mail)]);
    store.upsertCommsItem(item);
    store.resolveCommsEvent(item, 'resolved_by_reconciler');
    new WhoIsMe(store, config(), () => []).refresh();
    store.upsertCommsItem(withOwnMessages(item, config()));
    expect(store.getCommsById(item.id)).toMatchObject({ state: 'waiting' });
  });

  it('keeps a message from an account settled that it no longer lists, also after a press and its Undo', () => {
    const store = new Store(':memory:');
    const item = conversation([say('Rob', 'Can you send the plan?')], {
      channel: 'Slack', sourceFile: null, linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Rob', subject: 'x' } });
    store.upsertCommsItem(item);
    const me = new WhoIsMe(store, config(), () => []);
    const press = (mine: boolean | null) => {
      me.say('Rob', mine);
      const { state, messages } = store.getCommsById(item.id)!;
      return [state, messages![0].isOperator];
    };
    // While it is open, a press closes it and Undo opens it again.
    expect([press(true), press(null)]).toEqual([['waiting', true], ['needs_reply', false]]);
    store.updateCommsState(item.id, 'waiting');
    expect([press(true), press(null)]).toEqual([['waiting', true], ['waiting', false]]);
  });

  it('looks at a stored mail as at one that it reads', () => {
    const store = new Store(':memory:');
    const from = (sender: string, text: string, patch: Partial<CommsMessage> = {}) => {
      const row = conversation([say(sender, text, patch)], { channel: 'Email', conversationKey: `email:ops@studio.example:plan ${made}:robin@agency.example` });
      store.upsertCommsItem(row);
      return row.id;
    };
    const own = 'Robin Hale <robin@agency.example>';
    const rows = [from(own, 'Hello'), from('Robin Hale Moreno <robin@agency.example>', 'Hello'), from(own, 'This is an automated message.'),
      // Only the beginning of a long mail is stored. What told that a machine wrote it can stand behind that, so the row says so.
      from(own, 'Hello', { truncated: true }), from(own, 'Hello', { truncated: true, automatedEvidence: true }), from(own, 'Hello', { truncated: true, automatedEvidence: false })];
    new WhoIsMe(store, config(), () => []).refresh();
    expect(rows.map((id) => store.getCommsById(id)!.messages![0].isOperator)).toEqual([true, false, false, false, false, true]);
  });

  it('brings a long mail back to their side with Undo, and never one that a machine wrote', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-messages-'));
    try {
      fs.mkdirSync(path.join(dir, 'meetings'));
      const long = 'The plan has many pages. '.repeat(400);
      const file = (name: string, body: string) => fs.writeFileSync(path.join(dir, 'meetings', `2026-12-02-studio-inbox-${name}.md`),
        `---\nsource: zoho-mail\naccount: ops@studio.example\ntitle: Team Inbox\n---\n- Sender: Robin Hale Moreno <robin@agency.example>\n- To: Dana Reyes <dana@northwind.example>\n- Subject: Plan ${name}\n- Received: 2026-12-02T09:00:00Z\n\n${body}\n`);
      file('0900', long);
      file('1000', `${long}\n\nThis is an automated message, please do not reply.`);
      const store = new Store(':memory:');
      const who = config({ vaultDir: dir });
      const me = new WhoIsMe(store, who, () => [{ accountLabel: null, authMode: null, metadata: { me: { name: 'Robin Hale Moreno', address: null } } }]);
      for (const item of collectVaultComms(who).items) store.upsertCommsItem(item);
      const sides = () => Object.fromEntries(store.listComms().map(({ subject, messages }) => [subject.slice(0, 9), messages!.map(({ truncated, isOperator }) => [truncated, isOperator])]));
      const read = { 'Plan 0900': [[true, true]], 'Plan 1000': [[true, false]] };
      expect(sides()).toEqual(read);
      me.say('Robin Hale Moreno', false);
      expect(sides()).toEqual({ ...read, 'Plan 0900': [[true, false]] });
      me.say('Robin Hale Moreno', null);
      expect(sides()).toEqual(read);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('and the next read that knows better who wrote', () => {
    const who = config({ me: { ...nobody, addresses: ['robin@agency.example'] } });
    const asked = say('Dana Reyes', 'Can you send the plan?', mail);
    const own = say('Studio Desk', 'Which one do you want?', mail);
    // The version before this one did not keep the address, so what it stored says nothing about whose mail it is.
    const knownNow = { ...own, address: 'robin@agency.example' };
    let store: Store;
    let item: CommsItem;
    beforeEach(() => {
      store = new Store(':memory:');
      item = conversation([asked, own]);
      store.upsertCommsItem(item);
    });
    const read = (messages: CommsMessage[]) => {
      const { id, conversationKey, sourceFile } = item;
      store.upsertCommsItem(withOwnMessages(conversation(messages, { id, conversationKey, sourceFile }), who));
      const { state, messages: stored } = store.getCommsById(id)!;
      return [state, stored!.map(({ isOperator }) => isOperator)];
    };

    it('takes it, although the last message from somebody else is an older one then', () => {
      const sent = { ...own, text: 'Sent it. Can you check the numbers?' };
      const more = say('Studio Desk', 'The numbers are on page two.', { ...mail, address: 'robin@agency.example' });
      for (const newer of [[], [more]]) {
        item = conversation([asked, sent]);
        store.upsertCommsItem(item);
        expect(store.getCommsById(item.id)!.state).toBe('needs_reply');
        expect(read([asked, { ...sent, address: 'robin@agency.example' }, ...newer])).toEqual(['waiting', [false, true, ...newer.map(() => true)]]);
      }
    });

    it('keeps what was put away until somebody else writes', () => {
      store.updateCommsState(item.id, 'archived');
      const later = { ...knownNow, id: 'later', text: 'Shall I send both?' };
      expect(read([asked, knownNow])[0]).toBe('archived');
      store.db.prepare('UPDATE comms_items SET messages_json = ? WHERE id = ?').run(JSON.stringify([asked, own]), item.id);
      expect(read([asked, knownNow, later])[0]).toBe('archived');
      store.db.prepare('UPDATE comms_items SET messages_json = ? WHERE id = ?').run(JSON.stringify([asked, own]), item.id);
      expect(read([asked, knownNow, say('Dana Reyes', 'Can you send both?', mail)])).toEqual(['needs_reply', [false, true, false]]);
    });

    it('keeps a settled question settled', () => {
      store.resolveCommsEvent(item, 'resolved_by_reconciler');
      const answer = say('Studio Desk', 'Shall I send both?', { ...mail, address: 'robin@agency.example' });
      const more = say('Dana Reyes', 'And the logo, can you send it?', mail);
      item = conversation([asked, own, more]);
      store.upsertCommsItem(item);
      store.resolveCommsEvent(item, 'resolved_by_reconciler');
      expect(read([asked, knownNow, more])[0]).toBe('waiting');
      expect(read([asked, knownNow, more])[0]).toBe('waiting');
      expect(read([asked, knownNow, more, answer, say('Dana Reyes', 'Yes. Can you do it today?', mail)])[0]).toBe('needs_reply');
    });

    it('leaves an older copy alone', () => {
      expect(read([asked])).toEqual(['needs_reply', [false, false]]);
      const both = conversation([asked, own, say('Dana Reyes', 'The red one.', mail)], { id: item.id, conversationKey: item.conversationKey, sourceFile: item.sourceFile });
      store.upsertCommsItem(both);
      expect(read([asked, knownNow])[1]).toEqual([false, false, false]);
    });

    it('brings nothing back when it read more of the conversation than is stored', () => {
      // In the part that is not stored somebody else wrote who could be the person too.
      const other = say('Robin Hale Moreno', 'Which one do you want?', mail);
      item = conversation([asked, other]);
      store.upsertCommsItem(item);
      store.updateCommsState(item.id, 'archived');
      new WhoIsMe(store, config(), () => []).refresh();
      expect(store.getCommsById(item.id)!.messages!.map(({ isOperator }) => isOperator)).toEqual([false, true]);
      store.upsertCommsItem(conversation([asked, other], { id: item.id, conversationKey: item.conversationKey, sourceFile: item.sourceFile }));
      expect(store.getCommsById(item.id)!.state).toBe('archived');
    });

    it('brings nothing back where the person\'s clock differs from the one in keys', () => {
      const inKeys = (row: CommsItem) => ({ ...row, keyAt: new Date(Date.parse(row.lastInboundAt!) - 3 * 3_600_000).toISOString() });
      const answered = say('Robin Hale Moreno', 'Which one do you want?', mail);
      const again = say('Dana Reyes', 'The blue one. Can you send it?', mail);
      for (const messages of [[asked, answered], [asked, answered, again]]) {
        item = inKeys(conversation(messages));
        store.upsertCommsItem(item);
        store.updateCommsState(item.id, 'archived');
        new WhoIsMe(store, config(), () => []).refresh();
        store.deleteMeta('comms_marked_for');
        expect(store.getCommsById(item.id)!.messages![1].isOperator).toBe(true);
        const next = withOwnMessages({ ...item, keyAt: undefined }, config());
        store.upsertCommsItem({ ...inKeys(next), state: 'needs_reply', direction: 'inbound' });
        expect(store.getCommsById(item.id)!.state).toBe('archived');
      }
    });
  });

  it('reads a file with both names on it, and files a mail under who it went to', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-messages-'));
    try {
      const meetings = path.join(dir, 'meetings');
      fs.mkdirSync(meetings);
      const write = (name: string, text: string) => fs.writeFileSync(path.join(meetings, name), text);
      const note = (comments: [string, string][]) => `---\ntitle: Northwind\nsource: missive\n---\n\`\`\`json\n${JSON.stringify({
        internal_comments: comments.map(([name, body], index) => ({ id: `c${index}`, created_at: Date.UTC(2026, 11, 1, 10, index) / 1000, author: { name }, body })),
        external_messages: [{ id: 'x1', delivered_at: Date.UTC(2026, 11, 1, 9) / 1000, from_field: { name: 'Dana Reyes', address: 'Dana@northwind.example' }, body: 'Can you send the plan?' }],
      })}\n\`\`\`\n`;
      write('2026-12-01-northwind-missive.md', note([['Lee Park', 'Who answers?'], ['Robin Hale Moreno', 'I do, can you check the numbers?']]));
      write('2026-12-01-family-missive.md', note([['Robin Hale Moreno', 'I do.'], ['Robin Hale Lopez', 'Can you?']]));
      write('2026-12-01-studio-inbox-0900.md', '---\nsource: zoho-mail\naccount: ops@studio.example\ntitle: Team Inbox\n---\n- Sender: Robin Hale Moreno <robin@agency.example>\n- To: Dana Reyes <dana@northwind.example>\n- Subject: Plan\n- Received: 2026-12-01T09:00:00Z\n\nCan you look at the plan?\n');
      const who = config({ vaultDir: dir, me: { names: ['Robin Hale Moreno'], addresses: ['robin@agency.example'], said: {} } });
      const items = collectVaultComms(who).items;
      const rowOf = (file: string) => items.find(({ sourceFile }) => sourceFile === file)!;
      const messages = rowOf('2026-12-01-northwind-missive.md').messages!;
      expect(messages.map(({ sender, isOperator, address }) => [sender, isOperator, address])).toEqual([
        ['Dana Reyes', false, 'dana@northwind.example'], ['Lee Park', false, undefined], ['Robin Hale Moreno', true, undefined],
      ]);
      const family = collectVaultComms({ ...who, me: nobody }).items.find(({ sourceFile }) => sourceFile === '2026-12-01-family-missive.md')!;
      expect(family.messages!.filter(({ isOperator }) => isOperator)).toEqual([]);
      expect(rowOf('2026-12-01-studio-inbox-0900.md')).toMatchObject({ contact: 'Dana Reyes', direction: 'waiting_external', state: 'waiting' });

      // Their answer joins the mail it answers. What a machine sends in their name is not theirs.
      const note2 = (clock: string, from: string, to: string, subject: string, body: string) => write(`2026-12-02-studio-inbox-${clock}.md`,
        `---\nsource: zoho-mail\naccount: ops@studio.example\ntitle: Team Inbox\n---\n- Sender: ${from}\n- To: ${to}\n- Subject: ${subject}\n- Received: 2026-12-02T${clock.slice(0, 2)}:00:00Z\n\n${body}\n`);
      const [dana, robin, lopez] = ['Dana Reyes <dana@northwind.example>', 'Robin Hale Moreno <robin@agency.example>', 'Robin Hale Lopez <lopez@northwind.example>'];
      note2('0900', dana, 'ops@studio.example', 'Logo', 'Can you send the logo?');
      note2('1000', robin, dana, 'Re: Logo', 'Here it is.');
      note2('1100', robin, lopez, 'Party', 'Can you bring a cake?');
      note2('1200', lopez, robin, 'Re: Party', 'Can you bring one too?');
      note2('1300', 'Robin Hale Moreno <robin@studio.example>', 'Lee Park <lee@studio.example>', '', 'Can you call me?');
      note2('1400', 'Robin Hale Moreno <digest@tracker.example>', dana, 'Digest', 'This is an automated message. Can you confirm it?');
      const mails = collectVaultComms(who).items.filter(({ conversationKey }) => /:(?:logo|party|from|digest):/.test(conversationKey!));
      expect(mails.map(({ conversationKey, contact, messages: read }) => [conversationKey!.split(':').slice(2).join(':'), contact, read!.map(({ isOperator }) => isOperator)]).sort()).toEqual([
        ['digest:digest@tracker.example', 'Robin Hale Moreno', [false]],
        ['from:lee@studio.example', 'Lee Park', [true]],
        ['logo:dana@northwind.example', 'Dana Reyes', [false, true]],
        ['party:lopez@northwind.example', 'Robin Hale Lopez', [true, false]],
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives a mail back to its writer when it is not theirs after all', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-messages-'));
    try {
      fs.mkdirSync(path.join(dir, 'meetings'));
      const mail2 = (clock: string, from: string, to: string, body: string) => fs.writeFileSync(path.join(dir, 'meetings', `2026-12-02-studio-inbox-${clock}.md`),
        `---\nsource: zoho-mail\naccount: ops@studio.example\ntitle: Team Inbox\n---\n- Sender: ${from}\n- To: ${to}\n- Subject: Logo\n- Received: 2026-12-02T${clock.slice(0, 2)}:00:00Z\n\n${body}\n`);
      const dana = 'Dana Reyes <dana@northwind.example>';
      mail2('0900', dana, 'ops@studio.example', 'Can you send the logo?');
      mail2('1000', 'Robin Hale Moreno <robin@agency.example>', dana, 'Sent it. Can you check the colours?');
      const store = new Store(':memory:');
      const who = config({ vaultDir: dir });
      const [byName, byAddress] = [{ name: 'Robin Hale Moreno', address: null }, { name: null, address: 'robin@agency.example' }].map((me) => ({ accountLabel: null, authMode: null, metadata: { me } }));
      let account: typeof byName | null = byName;
      const me = new WhoIsMe(store, who, () => (account ? [account] : []));
      /** What a sync does with the files: whose conversation it is, its state, and which of its mails are the person's own. */
      const sync = () => {
        me.refresh();
        const { items, supersededFiles } = collectVaultComms(who);
        for (const item of items) store.upsertCommsItem(item);
        store.pruneSupersededVaultSnapshots(items, supersededFiles);
        return store.listComms().map(({ contact, state, messages }) => [contact, state, messages!.map(({ isOperator }) => isOperator)]).sort();
      };
      const joined = (state: string) => [['Dana Reyes', state, [false, true]]];
      const apart = (state: string) => [['Dana Reyes', state, [false]], ['Robin Hale Moreno', 'needs_reply', [false]]];
      expect(sync()).toEqual(joined('waiting'));
      me.say('Robin Hale Moreno', false);
      for (let i = 0; i < 2; i++) expect(sync()).toEqual(apart('needs_reply'));
      me.say('Robin Hale Moreno', null);
      for (let i = 0; i < 2; i++) expect(sync()).toEqual(joined('waiting'));

      // The account that said so is disconnected.
      for (const one of [byAddress, null, byAddress]) {
        account = one;
        for (let i = 0; i < 2; i++) expect(sync()).toEqual(one ? joined('waiting') : apart('needs_reply'));
      }

      // What was put away stays so both times, also when Dana wrote once more after it.
      mail2('1100', dana, 'ops@studio.example', 'And the poster, can you send it?');
      expect(sync()).toEqual([['Dana Reyes', 'needs_reply', [false, true, false]]]);
      store.updateCommsState(store.listComms()[0].id, 'archived');
      account = null;
      expect(sync()).toEqual([['Dana Reyes', 'archived', [false, false]], ['Robin Hale Moreno', 'needs_reply', [false]]]);
      account = byAddress;
      expect(sync()).toEqual([['Dana Reyes', 'archived', [false, true, false]]]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads "Thanks" with a name of theirs behind it in WhatsApp on this Mac', async () => {
    const said = (id: string, fromMe: boolean, text: string) => ({ id, fromMe, sender: fromMe ? 'You' : 'Dana Reyes', text, sentAt: at(1) });
    const chat = { id: '15550001111@s.whatsapp.net', name: 'Dana Reyes', alias: null, kind: 'person', lastMessageAt: at(1), archived: false };
    const intake = new WhatsAppIntake(new Store(':memory:'), config({ operatorNames: [], me: { ...nobody, names: ['Robin Hale'] } }), {
      isMac: () => true, installed: () => true, check: async () => ({ ok: true, value: true }), listChats: async () => ({ ok: true, value: [chat] }),
      readConversations: async () => ({ ok: true, value: [{ chat, messages: [said('w1', true, 'Sent.'), said('w2', false, 'Thanks Robin Hale')] }] }),
    } as unknown as WhatsAppMacAdapter);
    await intake.connect();
    await intake.setSelection({ allChats: true, chatIds: [] });
    expect((await intake.collect()).items).toMatchObject([{ state: 'waiting', waitReason: 'acknowledged' }]);
  });

  it('does not bring back a message from a connected account that the person said is theirs', async () => {
    const said = { rob: { name: 'Rob', mine: true } };
    const row = conversation([say('Rob', 'Can you send the plan?', { external: false })], { id: 'linked:slack:1', channel: 'Slack', sourceFile: null });
    const read = async (me?: Me) => (await collectLinkedAccounts({ workspaces: [workspace], operatorNames: [], me }, {
      credentials: { list: () => [{ connectorId: 'slack', via: 'api_key', token: 't', settings: {}, account: null }] },
      readers: { slack: async () => ({ items: [{ connectorId: 'slack', externalId: '1', title: 'Rob', reason: 'Message', url: null, updatedAt: at(1), comms: row }] }) },
      signInAlerts: () => [], knownConnectorIds: ['slack'], route: () => ({ mode: 'all', workspaceIds: [], updatedAt: null }),
    } as unknown as Parameters<typeof collectLinkedAccounts>[1])).comms!.map(({ id }) => id);
    expect(await read()).toEqual(['linked:slack:1']);
    expect(await read({ ...nobody, said })).toEqual([]);
  });
});

describe('"This is me" on a name', () => {
  let dir: string;
  let running: Awaited<ReturnType<typeof createApp>>;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-names-'));
    vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
    running = await createApp({
      dbPath: path.join(dir, 'inbox.sqlite'), disableTimer: true, webDistDir: path.join(dir, 'no-web-build'),
      configOverride: { t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: '', wattsonDir: '', vaultDir: '', t3WatchEntry: '', workspaces: [workspace] },
    });
  });
  afterEach(async () => {
    await running.app.close();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const put = async (payload: object) => {
    const res = await running.app.inject({ method: 'PUT', url: '/api/comms/my-names', payload });
    return { status: res.statusCode, body: res.json() as MyNameResponse };
  };
  const waits = (snapshot: DashboardSnapshot) => snapshot.comms.filter(({ state }) => state === 'needs_reply').map(({ contact }) => contact).sort();

  it('counts in every conversation and after a restart, and Undo takes it back', async () => {
    const { store, sync } = running;
    store.upsertCommsItem(conversation([say('Dana Reyes', 'Hi'), say('Rob H.', 'Can you send the plan?')], { contact: 'Launch crew' }));
    store.upsertCommsItem(conversation([say('Rob H.', 'Can you call me?')], { contact: 'Rob H.' }));
    store.upsertCommsItem(conversation([say('Lee Park', 'Can you call me?')], { contact: 'Lee Park' }));
    expect(waits(sync.buildSnapshot())).toEqual(['Launch crew', 'Lee Park', 'Rob H.']);

    const { body } = await put({ name: ' rob  H. ', mine: true });
    expect([body.before, waits(body.snapshot)]).toEqual([null, ['Lee Park']]);
    expect(body.snapshot.people!.find(({ name }) => name === 'Launch crew')!.lastLine).toMatchObject({ fromYou: true, text: 'Can you send the plan?', sender: null });
    expect(running.config.me!.said).toEqual({ 'rob h.': { name: 'rob H.', mine: true } });
    const again = { operatorNames: [], operatorEmail: '', workspaces: [workspace] } as unknown as RuntimeConfig;
    // Known before the first sync, because the accounts are read first.
    new WhoIsMe(store, again, () => []);
    expect(again.me!.said).toHaveProperty('rob h.');

    const undone = await put({ name: 'Rob H.', mine: null });
    expect([undone.body.before, waits(undone.body.snapshot)]).toEqual([true, ['Launch crew', 'Lee Park', 'Rob H.']]);
  });

  it('works the other way round for a name that was taken for theirs', async () => {
    const { store, sync } = running;
    running.config.operatorNames = ['Robin Hale'];
    sync.whoIsMe!.refresh();
    store.upsertCommsItem(withOwnMessages(conversation([say('Robin Hale Moreno', 'Can you call me?')], { contact: 'Launch crew' }), running.config));
    expect(waits(sync.buildSnapshot())).toEqual([]);
    expect(waits((await put({ name: 'Robin Hale Moreno', mine: false })).body.snapshot)).toEqual(['Launch crew']);
    expect(waits((await put({ name: 'Robin Hale Moreno', mine: null })).body.snapshot)).toEqual([]);
  });

  it('counts for the files that a sync read just before the press', async () => {
    const { store, sync } = running;
    const read = conversation([say('Rob H.', 'Can you call me?')], { contact: 'Launch crew' });
    const adapters = Reflect.get(sync, 'adapters') as { vault: { collectComms: () => unknown } };
    vi.spyOn(adapters.vault, 'collectComms').mockReturnValue({ items: [read], scannedOk: true, supersededFiles: [] });
    sync.whatsapp = { collect: async () => { sync.whoIsMe!.say('Rob H.', true); return { items: [], ok: true }; }, keepChosen: () => [] };
    await sync.syncNow(false);
    expect(store.getCommsById(read.id)).toMatchObject({ state: 'waiting', messages: [{ isOperator: true, knownBy: 'name' }] });
  });

  it('refuses a name that is none, and one that can be many people', async () => {
    const wrong = [{}, { name: ' ', mine: true }, { name: 'Rob', mine: 'yes' }, { name: 'x'.repeat(301), mine: true }, { name: 'Teammate', mine: true }, { name: '"missive"', mine: true },
      { name: 'Group member', mine: true }, { name: 'Group member 0001', mine: true }];
    for (const payload of wrong) expect((await put(payload)).status).toBe(400);
  });

  it('knows the accounts that are connected, until they are disconnected', () => {
    const { store, config, sync } = running;
    const connectors = new ConnectorStore(store.db);
    connectors.upsertConnector({ id: 'missive', tier: 'tier_b', status: 'connected', accountLabel: 'robin@studio.example', authMode: 'api_key', metadata: { me: { name: 'Robin Hale', address: 'robin@studio.example' } } });
    sync.whoIsMe!.refresh();
    expect(config.me).toEqual({ names: ['Robin Hale'], addresses: ['robin@studio.example'], said: {} });
    connectors.forgetAccount('missive');
    sync.whoIsMe!.refresh();
    expect(config.me).toEqual(nobody);
  });
});
