import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { at, clients, Talks, waitsOn } from '../../__tests__/made-up-talk.js';
import { asked, away, known, machine, NOW, project, pull, pullSource, reviews, row, thread } from '../../__tests__/made-up-work.js';

let talks: Talks;
const open = async (...given: Parameters<typeof Talks.start>) => {
  talks?.stop();
  return (talks = await Talks.start(...given));
};
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  await open();
});
afterEach(() => {
  talks.stop();
  vi.useRealTimers();
});

const PULL = 'https://github.com/acme/shop/pull/214';
const THEO = 'Theo Nakamura';
/** The work with other pull requests in the lists of the tools, with these threads instead of those with the same ID, and without one. */
const work = ({ pulls, threads = [], without }: { pulls?: Parameters<typeof reviews>[0]; threads?: ReturnType<typeof thread>[]; without?: string }) => {
  const { machines: [one], board } = clients();
  const others = one.threads.filter(({ id }) => id !== without && !threads.some((other) => other.id === id));
  return { machines: [{ ...one, threads: [...threads, ...others] }], board: pulls ? [...board.slice(0, -1), reviews(pulls)] : board };
};

describe('what is certain', () => {
  it('stands where a message names a key, a link or a number with its repository', async () => {
    talks.chat(THEO, [
      [THEO, 'NW-131 is ready for you'], [THEO, `Please look at <${PULL}|this one>`], ['You', 'Is #214 in acme/shop yours?'], [THEO, 'And shop#214 has a conflict'], [THEO, 'Lunch?'],
    ]);
    expect(await talks.said('Invoices')).toEqual(['task:NW-131 | Theo Nakamura: NW-131 is ready for you | certain: Names NW-131']);
    expect(await talks.said('Returns')).toEqual([
      '214 | Theo Nakamura: And shop#214 has a conflict | certain: Names #214 in acme/shop',
      '214 | to Theo Nakamura: Is #214 in acme/shop yours? | certain: Names #214 in acme/shop',
      '214 | Theo Nakamura: Please look at this one | certain: Links to #214',
    ]);
  });

  it('goes by the subject of a mail, and never by what a mail quotes or a machine sent', async () => {
    const mail = { channel: 'Email', conversationKey: null };
    talks.chat('Omar Haddad', [['Omar Haddad', 'Hello Dana,\n\nit is done.\n\nOmar'], ['You', 'Thank you!\n\nOn Tue, 22 Dec 2026 at 10:00, Omar Haddad wrote:\n> what about ENG-14?']], { ...mail, id: 'one', subject: 'Re: NW-131 Failed invoices' });
    talks.chat('GitHub', [['notifications@example.com', `[acme/shop] Run failed: Tests - returns/page\n\n${PULL}`]], { ...mail, id: 'two', subject: '[acme/shop] PR run failed: Tests' });
    expect(await talks.said('Invoices')).toEqual([
      'task:NW-131 | to Omar Haddad: Thank you! | certain: Its subject names NW-131', 'task:NW-131 | Omar Haddad: Hello Dana, it is done. Omar | certain: Its subject names NW-131',
    ]);
    expect([await talks.said('Returns'), await talks.said('Gift cards')]).toEqual([[], []]);
  });

  it('gives a key that two clients have to the one who speaks', async () => {
    talks.chat('#acme', [[THEO, 'ENG-12 can go out', 1]], { id: 'a', group: 'Acme' });
    talks.chat('#clinic', [['Omar Haddad', 'ENG-12 can go out', 2]], { id: 'n', group: 'Northwind' });
    // Nobody can say which one is meant here.
    talks.chat('Lee Park', [['Lee Park', 'ENG-12 can go out', 3]], { id: 'x' });
    expect(await talks.said('Gift cards')).toEqual(['task:ENG-12 | Theo Nakamura: ENG-12 can go out | certain: Names ENG-12']);
    expect(await talks.said('Rota')).toEqual(['task:rota-ENG-12 | Omar Haddad: ENG-12 can go out | certain: Names ENG-12']);
  });

  it('goes to another client only when the one who speaks has no such tasks, and asks when nobody can tell', async () => {
    const { machines: [one], board } = clients();
    const [pier, boats] = [project('pier', 'pier', 'harbor/pier'), project('boats', 'boats', 'harbor/boats')];
    const harbor = { ...one, projects: [...one.projects, pier, boats], threads: [...one.threads, thread('pier', 'Harbor: Pier'), thread('boats', 'Harbor: Boats')] };
    await open({ machines: [harbor], board });
    talks.chat('#clinic', [['Omar Haddad', 'ENG-14 blocks us', 1]], { id: 'n', group: 'Northwind' });
    talks.chat('#acme', [[THEO, 'NW-131 blocks us', 2]], { id: 'a', group: 'Acme' });
    talks.chat('#harbor', [['Lee Park', 'ENG-15 blocks us', 3]], { id: 'h', group: 'Harbor' });
    expect(await talks.said('Invoices')).toEqual(['task:NW-131 | Theo Nakamura: NW-131 blocks us | certain: Names NW-131']);
    expect(await talks.said('Gift cards')).toEqual(['task:ENG-15 | Lee Park: ENG-15 blocks us | proposed: Names ENG-15']);
  });

  it('asks when the words only look like a key', async () => {
    talks.chat('Omar Haddad', [['Omar Haddad', 'It only happens on ios-18']]);
    expect(await talks.said('Rota')).toEqual(['task:rota-IOS-18 | Omar Haddad: It only happens on ios-18 | proposed: Says “ios-18”']);
  });

  it('knows the draft of a thread when it is sent, and has it once when the channel brings it too', async () => {
    const text = 'Hi Theo, the page about returns is ready for you. Could you look at the two open points? Dana';
    const draft = talks.draft(THEO, text, 'returns');
    expect(await talks.said('Returns')).toEqual([]);
    talks.store.updateCommsState(draft.id, 'approved');
    expect(await talks.said('Returns')).toEqual([`214 | to Theo Nakamura: ${text} | certain: Written by Acme: Returns`]);
    expect(talks.shown('Returns')[0].conversation).toBe(draft.id);
    // Three weeks later the same words are another message.
    talks.chat(THEO, [['You', text, 21 * 24 * 60]]);
    await talks.messages.caughtUp();
    expect(talks.shown('Returns').map(({ conversation }) => conversation)).toEqual([draft.id]);
    // An edited ending, a different recipient or an unsent draft proves nothing.
    talks.chat(THEO, [['You', `${text.replace(' Dana', '')} Thanks!`, 30], ['You', 'Hi Theo, the page about the weather is nice', 31]]);
    talks.chat('Sam Lee', [['You', text, 30]]);
    expect(await talks.said('Returns')).toEqual([`214 | to Theo Nakamura: ${text} | certain: Written by Acme: Returns`]);
    expect(talks.shown('Returns')[0].conversation).toBe(draft.id);
    talks.chat(THEO, [['You', text, 32]]);
    await talks.messages.caughtUp();
    expect(talks.shown('Returns')[0].conversation).toBe('comm_theo_nakamura');
  });

  it('uses the edited words the person sent and never the unsent text', async () => {
    const draft = talks.draft(THEO, 'Please review NW-131.', 'returns');
    talks.store.updateCommsState(draft.id, 'approved', { sentText: 'The return labels are ready.' });
    expect(await talks.said('Invoices')).toEqual([]);
    expect(await talks.said('Returns')).toEqual(['214 | to Theo Nakamura: The return labels are ready. | certain: Written by Acme: Returns']);
  });

  it('takes a draft that names something for that, and not for the work of its thread', async () => {
    const draft = talks.draft('Omar Haddad', 'Hi Omar, could you say how far NW-131 is? We wait for it with the returns.', 'returns');
    talks.store.updateCommsState(draft.id, 'approved');
    expect([await talks.said('Returns'), (await talks.said('Invoices')).length]).toEqual([[], 1]);
  });

  it('counts what the person answered to such a message', async () => {
    const linkedReply = { connectorId: 'slack' as const, generation: 1, recipient: 'D1', subject: '' };
    talks.chat(THEO, [[THEO, `Should ${PULL} wait for the new texts?`, 1]], { id: 'linked:slack:1', sourceFile: null, state: 'needs_reply', direction: 'inbound', linkedReply });
    talks.chat(THEO, [[THEO, 'See you at lunch?', 2]], { id: 'linked:slack:2', sourceFile: null, state: 'needs_reply', direction: 'inbound', linkedReply });
    await talks.messages.caughtUp();
    talks.store.markReplySent('linked:slack:1', 'No, go ahead.', at(5));
    talks.store.markReplySent('linked:slack:2', 'Yes!', at(6));
    expect(await talks.said('Returns')).toEqual([
      '214 | to Theo Nakamura: No, go ahead. | proposed: Your answer to a message about this', `214 | Theo Nakamura: Should ${PULL} wait for the new texts? | certain: Links to #214`,
    ]);
  });
});

describe('what is proposed', () => {
  const SAYS = 'I look at the return policy tomorrow';

  it('is what somebody says about something that waits on them, with the words that both share', async () => {
    talks.chat(THEO, [[THEO, SAYS], [THEO, 'Thanks, see you on Monday'], ['You', 'Great, the policy for returns is long']]);
    talks.chat('Omar Haddad', [['Omar Haddad', SAYS]]);
    expect(await talks.said('Returns')).toEqual([
      '214 | to Theo Nakamura: Great, the policy for returns is long | proposed: Both say “returns” and “policy”',
      '214 | Theo Nakamura: I look at the return policy tomorrow | proposed: Both say “return” and “policy”',
    ]);
  });

  it('is only what they say themselves in a group', async () => {
    talks.chat('#shop', [[THEO, SAYS, 1], ['Lee Park', 'The return policy is on my list too', 2], ['You', 'The return policy is long', 3]]);
    expect(await talks.said('Returns')).toHaveLength(1);
  });

  it('is what somebody says of a review or a number, as long as only one can be meant', async () => {
    const lines = [[THEO, 'The review comes tomorrow, sorry', 1], [THEO, '#214 is long', 2], [THEO, 'PR 214 in backend is long', 3]] as const;
    talks.chat(THEO, lines);
    expect(await talks.said('Returns')).toEqual(['214 | Theo Nakamura: #214 is long | proposed: Says #214', '214 | Theo Nakamura: The review comes tomorrow, sorry | proposed: Speaks of a review']);
    await open(work({ pulls: [waitsOn('theo-n', 'acme/shop', 214, 'Return policy page'), waitsOn('theo-n', 'acme/shop', 215, 'Size table')] }));
    talks.chat(THEO, lines);
    expect(await talks.said('Returns')).toEqual(['214 | Theo Nakamura: #214 is long | proposed: Says #214']);
  });

  it('is nothing when two things fit equally well, and the pull request when it is one of a task', async () => {
    await open(work({ pulls: [waitsOn('theo-n', 'acme/shop', 214, 'Return policy photos'), waitsOn('theo-n', 'acme/shop', 215, 'Return policy mail')] }));
    talks.chat(THEO, [[THEO, SAYS]]);
    expect(await talks.said('Returns')).toEqual([]);
    talks.chat(THEO, [[THEO, SAYS, 1], [THEO, 'The photos for the return policy are nice', 2]]);
    expect(await talks.said('Returns')).toHaveLength(1);
  });

  it('is asked once, and never again after a no', async () => {
    talks.chat(THEO, [[THEO, SAYS, 1]]);
    await talks.messages.caughtUp();
    const [message] = talks.shown('Returns');
    talks.messages.change(message.id, { link: 'not_about_it' });
    expect(await talks.said('Returns')).toEqual([]);
    talks.chat(THEO, [[THEO, SAYS, 1], [THEO, 'Hello?', 2]]);
    await talks.look({ board: [...clients().board, reviews([waitsOn('theo-n', 'acme/shop', 216, 'Return policy, second part')])] });
    expect(await talks.said('Returns')).toEqual([]);

    talks.messages.change(message.id, { asFound: true });
    expect(talks.shown('Returns')).toEqual([message]);
    talks.messages.change(message.id, { link: 'confirmed' });
    expect(talks.shown('Returns')).toEqual([{ ...message, link: 'confirmed' }]);
    // It holds when nothing waits any more, and after a restart.
    await talks.look(work({ pulls: [pull('acme/shop', 214, 'Return policy page')] }));
    talks.stop();
    talks.open();
    expect(talks.shown('Returns')).toEqual([{ ...message, link: 'confirmed' }]);
  });

  it('gives way as soon as something is certain', async () => {
    talks.chat(THEO, [[THEO, SAYS, 1]]);
    expect(await talks.said('Returns')).toHaveLength(1);
    talks.chat(THEO, [[THEO, `${SAYS}, and at ENG-12`, 1]], { group: 'Acme' });
    expect(await talks.said('Returns')).toEqual([]);
    expect(await talks.said('Gift cards')).toHaveLength(1);
  });

  it('is nothing from before it waited', async () => {
    await open(work({ threads: [thread('shop', 'Acme: Returns', { id: 'returns', moved: 0, pulls: [['acme/shop', 214, 'Return policy page']] })] }), {
      pulls: pullSource([known('acme/shop', 214, 'Return policy page', { asked: [asked('Theo Nakamura', at(-24 * 60))] })]),
    });
    talks.chat(THEO, [[THEO, SAYS, -2 * 24 * 60], [THEO, SAYS, -60]]);
    expect(talks.found.detail(talks.workstream('Returns')).waits).toMatchObject([{ on: 'Theo', since: at(-24 * 60) }]);
    expect((await talks.said('Returns')).length).toBe(1);
  });
});

it('takes nothing over the border of a group that is kept apart, on either side', async () => {
  for (const name of ['Northwind', 'Acme']) {
    await open();
    Object.assign(talks.found.work().list!.work, { apart: new Set([talks.group(name)]) });
    const lines = [[THEO, `${PULL} is good`], [THEO, 'I look at the return policy tomorrow'], ['You', 'Is #214 in acme/shop yours?']] as const;
    talks.chat(THEO, lines, { id: 'n', group: 'Northwind' });
    talks.chat('#clinic', lines, { id: 'c', group: 'Northwind' });
    expect(await talks.said('Returns')).toEqual([]);
    // The same in a chat of Acme's own.
    talks.chat(THEO, lines, { id: 'a', group: 'Acme' });
    expect(await talks.said('Returns')).toHaveLength(3);
    const [message] = talks.shown('Returns');
    expect(() => talks.messages.change(message.id, { about: 'task:NW-131' })).toThrow('same group');
    expect(talks.shown('Invoices')).toEqual([]);
  }
});

describe('the log', () => {
  const says = async (name = 'Returns') => (await talks.said(name)).map((line) => line.split(' | ').slice(0, 2).join(' | '));

  it('stays when the conversation went on, when its file is gone and when the pull request landed', async () => {
    talks.chat(THEO, [[THEO, `${PULL} is good`, 1]]);
    await talks.messages.caughtUp();
    talks.chat(THEO, [[THEO, 'Another day', 500]]);
    expect(await says()).toEqual([`214 | Theo Nakamura: ${PULL} is good`]);
    talks.store.db.exec('DELETE FROM comms_items');
    await talks.look(work({ pulls: [], threads: [thread('shop', 'Acme: Returns', { id: 'returns', merged: [['acme/shop', 214, 'Return policy page']] })] }));
    expect(await says()).toEqual([`214 | Theo Nakamura: ${PULL} is good`]);
    expect(talks.shown('Returns')[0].conversation).toBe(null);
  });

  it('follows its matter when workstreams become one, and comes back with one that was dismissed', async () => {
    talks.chat(THEO, [[THEO, `${PULL} is good`, 1]]);
    await talks.messages.caughtUp();
    const [returns, cards] = [talks.workstream('Returns'), talks.workstream('Gift cards')];
    talks.found.dismiss(returns, { why: 'out_of_date' });
    await talks.messages.caughtUp();
    talks.found.restore(returns);
    expect(await says()).toHaveLength(1);
    talks.found.merge(returns, cards);
    expect(await says('Gift cards')).toHaveLength(1);
    // Nobody speaks of the pull request any more, and there is no look yet after the restart.
    await talks.look(work({ pulls: [], without: 'returns' }));
    talks.stop();
    talks.open();
    expect(talks.messages.answer(cards).messages).toHaveLength(1);
  });

  it('goes from a thread to its first pull request, and stays there', async () => {
    const [cards, other] = [['acme/shop', 220, 'Cards'], ['acme/shop', 221, 'Cards, second part']] as const;
    const threads = (...pulls: (typeof cards | typeof other)[]) => ({ threads: [thread('shop', 'Acme: Gift cards', { id: 'cards', pulls: pulls.map((one) => [...one]) })], pulls: [] });
    await open(work(threads()));
    const draft = talks.draft('Lee Park', 'Hi Lee, may I have the texts for the gift cards? Dana', 'cards');
    talks.store.updateCommsState(draft.id, 'approved');
    expect((await says('Gift cards'))[0]).toMatch(/^thread:Studio:cards \| to Lee Park/);
    await talks.look(work(threads(cards)));
    expect((await says('Gift cards'))[0]).toMatch(/^220 \| /);
    await talks.look(work(threads(cards, other)));
    expect((await says('Gift cards'))[0]).toMatch(/^220 \| /);
  });

  it('forgets a chat that the person takes out of the app, and the one that nobody may read any more', async () => {
    talks.chat(THEO, [[THEO, `${PULL} is good`, 1]], { id: 'w', channel: 'WhatsApp', conversationKey: 'whatsapp-mac:1@s.whatsapp.net', sourceFile: null });
    expect(await says()).toHaveLength(1);
    talks.store.deleteCommsByConversationPrefix('whatsapp-mac:', new Set());
    expect(talks.shown('Returns')).toEqual([]);
    expect(talks.store.db.prepare('SELECT count(*) AS count FROM work_messages').get()).toEqual({ count: 0 });
    // Nothing of it comes back at the next look either.
    await talks.look();
    expect(talks.shown('Returns')).toEqual([]);
  });

  it('shows nothing of a hidden group', async () => {
    talks.chat('Omar Haddad', [['Omar Haddad', `${PULL} is good`, 1]], { group: 'Northwind' });
    expect(await says()).toHaveLength(1);
    talks.hidden.add(talks.group('Northwind'));
    expect(talks.shown('Returns')).toEqual([]);
  });

  it('hides the person, the wait and the answer buttons when the group of the work is hidden', async () => {
    talks.chat(THEO, [[THEO, `${PULL} is good`]]);
    await talks.messages.caughtUp();
    const id = talks.workstream('Returns');
    const before = talks.messages.answer(id);
    expect(before.matters[0].waits).toHaveLength(1);
    talks.hidden.add(talks.group('Acme'));
    expect(talks.messages.answer(id)).toEqual({ messages: [], matters: [] });
    expect(() => talks.messages.change(before.messages[0].id, { link: 'confirmed' })).toThrow('no longer here');
  });

  it('puts a message where the person says, and back', async () => {
    talks.chat(THEO, [[THEO, `${PULL} is good`, 1]]);
    await talks.messages.caughtUp();
    const [message] = talks.shown('Returns');
    talks.messages.change(message.id, { about: 'task:ENG-15' });
    expect([await says(), await talks.said('Gift cards')]).toEqual([[], [`task:ENG-15 | Theo Nakamura: ${PULL} is good | confirmed: You put it here`]]);
    talks.messages.change(talks.shown('Gift cards')[0].id, { asFound: true });
    expect([talks.shown('Returns'), talks.shown('Gift cards')]).toEqual([[message], []]);
    talks.messages.change(message.id, { about: 'workstream' });
    expect(talks.shown('Returns')).toMatchObject([{ about: 'workstream', link: 'confirmed' }]);
    await talks.look();
    expect(talks.shown('Returns')).toMatchObject([{ about: 'workstream', link: 'confirmed' }]);
    expect(() => talks.messages.change(message.id, { about: 'task:nothing' })).toThrow('no longer in the list');
    expect(() => talks.messages.change('nothing', { link: 'confirmed' })).toThrow('no longer here');
  });

  it('has a mail once that two accounts bring, and what the person says of it holds for both', async () => {
    const mail = (id: string, channel: string, minutes: number) => talks.chat('Omar Haddad', [['Omar Haddad', 'NW-131 is done', minutes]], { id, channel, conversationKey: null });
    mail('one', 'Email', 1);
    mail('two', 'Missive', 2);
    mail('three', 'Email', 30);
    await talks.messages.caughtUp();
    const all = talks.shown('Invoices');
    expect(all).toHaveLength(2);
    talks.messages.change(all[1].id, { link: 'not_about_it' });
    expect(talks.shown('Invoices')).toEqual([all[0]]);
    talks.messages.change(all[1].id, { asFound: true });
    expect(talks.shown('Invoices')).toEqual(all);
  });

  it('changes nothing while a tool is away', async () => {
    let gone = new Set<string>();
    await open(undefined, { away: () => away({ tools: gone }) });
    talks.chat('#clinic', [['Omar Haddad', 'ENG-14 blocks us', 1]], { group: 'Northwind' });
    talks.chat(THEO, [[THEO, 'ENG-15 is good', 2]]);
    const all = await says('Gift cards');
    expect(all).toHaveLength(1);
    gone = new Set(['linear', 'plane']);
    await talks.look({ board: [] });
    expect(await says('Gift cards')).toEqual(all);
  });
});
