import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { at, clients, Talks, waitsOn } from '../../__tests__/made-up-talk.js';
import { asked, known, pullSource, NOW, reviews, row } from '../../__tests__/made-up-work.js';

let talks: Talks;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  talks = await Talks.start();
});
afterEach(() => {
  talks.stop();
  vi.useRealTimers();
});

const PULL = 'pull:https://github.com/acme/shop/pull/214';
const URL = 'https://github.com/acme/shop/pull/214';
const write = (about: string, to: string, workstream = 'Returns') => talks.store.getCommsById(talks.messages.remind(talks.workstream(workstream), { about, to }).conversation)!;

describe('a reminder', () => {
  it('is a draft in the chat where the person last wrote to them, with what waits, since when and the link', () => {
    talks.chat('Theo Nakamura', [['You', 'Hi Theo', 1], ['Theo Nakamura', 'Hi!', 50]], { id: 'mail', channel: 'Email', conversationKey: null });
    talks.chat('Theo Nakamura', [['You', 'Lunch?', 30]], { id: 'slack', group: 'Acme' });
    talks.chat('Theo Nakamura', [['Theo Nakamura', 'Did you see this?', 80]], { id: 'app', channel: 'WhatsApp', conversationKey: 'whatsapp-mac:491701234567@s.whatsapp.net' });
    talks.chat('#shop', [['You', 'Hello all', 70]], { id: 'channel' });
    const draft = write(PULL, 'Theo');
    expect(draft).toMatchObject({ channel: 'Slack', contact: 'Theo Nakamura', direction: 'outbound_draft', state: 'pending_review', threadId: null, groupId: talks.group('Acme') });
    expect(draft.fullText).toBe(`Hi Theo, could you review “Return policy page” (#214)?\n${URL}`);
  });

  it('dates the draft from the review request and never offers a reminder to a team', async () => {
    talks.stop();
    const since = at(-1440);
    talks = await Talks.start(clients(), {
      pulls: pullSource([known('acme/shop', 214, 'Return policy page', { asked: [
        asked('Theo Nakamura', since), { name: 'Core', login: null, kind: 'team', since },
      ] })]),
    });
    const id = talks.workstream('Returns');
    expect(talks.found.detail(id).waits).toMatchObject([{ on: 'Theo', since }, { on: 'the Core team', since }]);
    expect(write(PULL, 'Theo').fullText).toContain('It has waited since Wednesday 23 December.');
    expect(() => write(PULL, 'the Core team')).toThrow();
  });

  it('has a subject when it is a mail, and says what is late', async () => {
    const { board, ...rest } = clients();
    await talks.look({ ...rest, board: [...board, row('plane:planeProjects', 'Rota', 'Northwind', [['ROT-3', 'Print the *new* table\nfor May', { by: 'Omar Haddad', due: '2026-12-18' }]])] });
    talks.chat('Omar Haddad', [['You', 'Thanks!', 1]], { channel: 'Email', conversationKey: null });
    expect(write('task:ROT-3', 'Omar', 'Rota').fullText).toBe(
      'Subject: Print the new table for May\n\nHi Omar,\n\nhow far is “Print the new table for May” (ROT-3)? It was due on Friday 18 December.\nhttps://example.com/ROT-3',
    );
  });

  it('stands by itself for somebody without a conversation, in the group of the work', () => {
    const draft = write(PULL, 'Theo');
    expect(draft).toMatchObject({ channel: 'Other', contact: 'theo-n', groupId: talks.group('Acme') });
  });

  it('does not treat incoming mail as a channel the person chose', () => {
    talks.chat('Theo Nakamura', [['Theo Nakamura', 'Hello!', 5]], { channel: 'Email', conversationKey: null });
    expect(write(PULL, 'Theo')).toMatchObject({ channel: 'Other', state: 'pending_review' });
  });

  it('preserves edits over a restart but never reuses a reminder for a new assignee with the same first name', async () => {
    talks.chat('Omar Haddad', [['You', 'Thanks!', 1]], { group: 'Northwind' });
    const remind = () => write('task:NW-131', 'Omar', 'Invoices');
    const first = remind();
    expect(first.contact).toBe('Omar Haddad');
    talks.store.db.prepare("UPDATE comms_items SET full_text = 'Edited reminder' WHERE id = ?").run(first.id);
    talks.stop();
    talks.open();
    await talks.look();
    expect(remind()).toMatchObject({ id: first.id, fullText: 'Edited reminder' });
    const life = clients();
    life.board[1].issues[0].assigneeName = 'Omar Smith';
    await talks.look(life);
    const next = remind();
    expect(next.id).not.toBe(first.id);
    expect(next).toMatchObject({ contact: 'Omar Smith', state: 'pending_review' });
    expect(talks.store.getCommsById(first.id)?.fullText).toBe('Edited reminder');
  });

  it.each(['hidden', 'apart'])('leaves an open draft alone when its group is now %s', (rule) => {
    talks.chat('Omar Haddad', [['You', 'Thanks!', 1]], { group: 'Acme' });
    const remind = () => write('task:NW-131', 'Omar', 'Invoices');
    const first = remind();
    const group = talks.group('Acme');
    expect(first.groupId).toBe(group);
    if (rule === 'hidden') talks.hidden.add(group);
    else Object.assign(talks.found.work().list!.work, { apart: new Set([group]) });
    const next = remind();
    expect(next.id).not.toBe(first.id);
    expect(next).toMatchObject({ groupId: talks.group('Northwind'), channel: 'Other', state: 'pending_review' });
    expect(remind().id).toBe(next.id);
  });

  it('is written once, until it is sent or put away', () => {
    const first = write(PULL, 'Theo');
    expect(write(PULL, 'Theo').id).toBe(first.id);
    talks.store.updateCommsState(first.id, 'archived');
    const second = write(PULL, 'Theo');
    expect(second.id).not.toBe(first.id);
    expect(talks.store.getCommsById(second.id)!.state).toBe('pending_review');
  });

  it('is in the log as soon as the person says that they sent it, whatever they made of its words', async () => {
    const { id } = write(PULL, 'Theo');
    expect(await talks.said('Returns')).toEqual([]);
    talks.store.db.prepare("UPDATE comms_items SET full_text = 'Theo, any news?' WHERE id = ?").run(id);
    talks.store.updateCommsState(id, 'approved');
    expect(await talks.said('Returns')).toEqual(['214 | to theo-n: Theo, any news? | certain: Your reminder']);
  });

  it('is refused in words when nothing waits on them', () => {
    expect(() => write(PULL, 'Omar')).toThrow('This does not wait on Omar any more.');
    expect(() => write('pull:https://github.com/acme/shop/pull/9', 'Theo')).toThrow('no longer in this workstream');
    expect(() => write(PULL, 'Theo', 'Rota')).toThrow('no longer in this workstream');
  });

  it('never goes over the border of a group that is kept apart', async () => {
    const life = clients();
    await talks.look({ ...life, board: [...life.board.slice(0, -1), reviews([waitsOn('theo-n', 'acme/shop', 214, 'Return policy page')])] });
    talks.chat('Theo Nakamura', [['You', 'Hi Theo', 1]], { group: 'Northwind' });
    const { list } = talks.found.work();
    Object.assign(list!.work, { apart: new Set([talks.group('Northwind')]) });
    expect(write(PULL, 'Theo')).toMatchObject({ channel: 'Other' });
  });
});
