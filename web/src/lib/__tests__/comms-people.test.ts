import { groupCommsRows, readCommsRow } from '@dusk/shared';
import { describe, expect, it } from 'vitest';
import {
  answeredFromHereAt,
  broughtDraftIdsOf,
  buildCommsChat,
  buildThreads,
  composerChoices,
  countChannels,
  countTabs,
  draftsOfCard,
  findAgain,
  firstShown,
  itemsToArchive,
  listPeople,
  lostConversation,
  nextToAnswer,
  ownMessageIds,
  readDirectory,
  rowTimes,
  searchPeople,
  threadItemId,
  threadMessages,
  threadToOpen,
  waitingDrafts,
  withHeldDrafts,
  withOlder,
  withSentReplies,
  type CommsPerson,
  type KeptReply,
  type ListQuery,
} from '@/lib/comms-people';
import { ago, chat, closedMeanwhile, DAY, directoryOf, draft, draftCard, HOUR, snapshotOf } from './comms-builders';

const ALL: ListQuery = { tab: 'all', channel: 'all', query: '', sort: 'newest' };
const names = (hits: readonly { person: CommsPerson }[]) => hits.map(({ person }) => person.name);
const only = (people: readonly CommsPerson[]) => {
  expect(people).toHaveLength(1);
  return people[0]!;
};

describe('who is listed', () => {
  const dana = chat({ id: 'dana', contact: 'Dana Reyes', lines: [[2 * DAY, 'them', 'Is Thursday fine?'], [30, 'them', 'Any news?']] });
  const danaMail = chat({ id: 'dana-mail', contact: 'Dana Reyes', channel: 'Outlook', subject: 'Invoice 42', lines: [[3 * HOUR, 'them', 'Here is the invoice.']] });
  const mira = chat({ id: 'mira', contact: 'Mira Holt', lines: [[HOUR, 'me', 'Sent.']] });
  const tom = draft({ id: 'tom-draft', contact: 'Tom Becker', minutesAgo: 5 });
  const lee = draft({ id: 'lee-draft', contact: 'Lee Park', minutesAgo: 50 });
  const old = chat({ id: 'old', contact: 'Olive Grant', lines: [[9 * DAY, 'them', 'Thanks!']], state: 'archived', waits: false });

  it('counts people, not conversations, and lists exactly the people it counts', () => {
    const directory = directoryOf([dana, danaMail, mira, tom, lee, old], [draftCard(lee)]);
    expect(countTabs(directory)).toEqual({ waiting_on_you: 1, drafts: 1, all: 4 });
    expect(names(listPeople(directory, { ...ALL, tab: 'waiting_on_you' }))).toEqual(['Dana Reyes']);
    // The draft that is a card in Needs you is answered there
    expect(names(listPeople(directory, { ...ALL, tab: 'drafts' }))).toEqual(['Tom Becker']);
    // Someone whose only conversation is put away is not listed
    expect(names(listPeople(directory, ALL))).toEqual(['Tom Becker', 'Dana Reyes', 'Lee Park', 'Mira Holt']);
  });

  it('does not list someone who was put away when the snapshot leaves their conversation out', () => {
    const { people } = snapshotOf([mira, old]);
    const directory = readDirectory(snapshotOf([mira], { people }), 'all');
    expect(countTabs(directory).all).toBe(1);
    expect(names(listPeople(directory, ALL))).toEqual(['Mira Holt']);
    expect(lostConversation(directory, 'old')).toMatchObject({ why: 'archived', person: null });
  });

  it('lists nobody on a channel where everything was put away', () => {
    const directory = directoryOf([dana, { ...danaMail, state: 'archived' }]);
    expect(names(listPeople(directory, ALL))).toEqual(['Dana Reyes']);
    expect(names(listPeople(directory, { ...ALL, channel: 'Email' }))).toEqual([]);
  });

  it('keeps the counts while a search or a channel narrows the list down', () => {
    const directory = directoryOf([dana, danaMail, mira, tom]);
    expect(names(listPeople(directory, { ...ALL, channel: 'Email' }))).toEqual(['Dana Reyes']);
    expect(names(listPeople(directory, { ...ALL, query: 'mira' }))).toEqual(['Mira Holt']);
    expect(countTabs(directory).all).toBe(3);
    expect(countChannels(directory, 'all').filter(({ count }) => count > 0)).toEqual([
      { channel: 'WhatsApp', count: 3 },
      { channel: 'Email', count: 1 },
    ]);
  });

  it('looks at one channel only when one is picked', () => {
    const quiet = chat({ id: 'dana-quiet', contact: 'Dana Reyes', channel: 'Outlook', subject: 'Invoice 42', lines: [[3 * HOUR, 'me', 'Paid, thank you.']] });
    const answer = draft({ id: 'dana-draft', contact: 'Dana Reyes', minutesAgo: 10 });
    const directory = directoryOf([dana, quiet, answer]);
    // She waits in WhatsApp, and the draft is for WhatsApp
    for (const tab of ['waiting_on_you', 'drafts'] as const) {
      expect(names(listPeople(directory, { ...ALL, tab, channel: 'WhatsApp' }))).toEqual(['Dana Reyes']);
      expect(listPeople(directory, { ...ALL, tab, channel: 'Email' })).toEqual([]);
      expect(countChannels(directory, tab).filter(({ count }) => count > 0)).toEqual([{ channel: 'WhatsApp', count: 1 }]);
    }
    const threads = buildThreads(only(directory.people), directory.items);
    expect(threadToOpen(threads, 'all')!.channelGroup).toBe('WhatsApp');
    expect(threadToOpen(threads, 'all', 'Email')!.channelGroup).toBe('Email');
    expect(threadToOpen(threads, 'all', 'Slack')!.channelGroup).toBe('WhatsApp');
  });

  it('keeps workspaces apart', () => {
    const elsewhere = chat({ id: 'dana-2', contact: 'Dana Reyes', workspace: 'northwind', lines: [[5, 'them', 'Hello']] });
    expect(countTabs(directoryOf([dana, elsewhere])).waiting_on_you).toBe(2);
    expect(countTabs(directoryOf([dana, elsewhere], [], 'northwind')).waiting_on_you).toBe(1);
  });

  it('tells two asks of one thread apart when a card names no draft', () => {
    const [first, second] = ['Hi Tom, the first.', 'Hi Tom, the second.'].map((text, i) =>
      draft({ id: `tom-${i}`, contact: 'Tom Becker', threadId: 'thread-tom', text }));
    const card = draftCard(first!, { draftContact: 'Tom Becker', draftBody: 'Hi Tom, the first.' });
    expect([...directoryOf([first!, second!], [card]).inNeedsYou]).toEqual(['tom-0']);
  });

  it('finds the card of a draft by the draft, also when the card calls its thread by the machine\'s name', () => {
    const [mine, other] = ['tom-0', 'tom-1'].map((id) => draft({ id, contact: 'Tom Becker', threadId: 'thread-tom' }));
    const card = { ...draftCard(mine!, { draftId: 'tom-0', draftContact: 'Tom Becker' }), threadId: '@studio/thread-tom' };
    expect([...directoryOf([mine!, other!], [card]).inNeedsYou]).toEqual(['tom-0']);
    expect(draftsOfCard(card, [other!, mine!])).toEqual([mine]);
    expect(draftsOfCard(card, [other!, { ...mine!, state: 'approved' }])).toEqual([]);
    expect(draftsOfCard({ ...card, kind: 'decision' }, [mine!])).toEqual([]);
  });

  it('shows two drafts for one person as they were written, in Comms and on the card of their message', () => {
    // An agent wrote both in one message, so they are of the same minute.
    const [first, second] = ['Hi Tom, the first.', 'Hi Tom, the second.'].map((text, i) =>
      draft({ id: ['z', 'a'][i]!, contact: 'Tom Becker', threadId: 'thread-tom', sourceMessageId: 'asks', text }));
    const { people } = groupCommsRows([first!, second!].map((item) => readCommsRow(item)));
    const directory = readDirectory(snapshotOf([first!, second!], { people, cards: [draftCard(first!, { draftId: 'z', draftIds: ['z', 'a'] })] }), 'all');
    expect(buildThreads(only(directory.people), directory.items)[0]!.drafts.map(({ item }) => item?.id)).toEqual(['z', 'a']);
    expect([...directory.inNeedsYou]).toEqual(['z', 'a']);
    const card = draftCard(first!, { draftId: 'z', draftIds: ['z', 'a'] });
    expect(draftsOfCard(card, [second!, first!]).map(({ id }) => id)).toEqual(['z', 'a']);
    expect(draftsOfCard(card, [second!, { ...first!, state: 'approved' }]).map(({ id }) => id)).toEqual(['a']);
  });

  it('counts a plan-read message draft on a decision card in Needs you, and drops it once answered or shown in a reading', () => {
    const readDraft = draft({ id: 'draft_read_nora123', contact: 'Nora Stein', threadId: 'thread-nora', text: 'Hi Nora, quotes ready.' });
    const otherDraft = draft({ id: 'draft_other', contact: 'Ben Park', threadId: 'thread-ben', text: 'Hi Ben.' });
    const brought = {
      what: 'message' as const,
      to: 'Nora Stein',
      via: 'WhatsApp',
      text: 'Hi Nora, quotes ready.',
      messageId: 'm-1',
      writtenAt: null,
      draftId: readDraft.id,
      commsId: null,
    };
    const reading = {
      kind: 'do' as const,
      number: null,
      oneOfSeveral: false,
      about: '',
      quote: 'Send quotes to Nora.',
      open: false,
      answers: [{ label: 'I sent it', says: 'I sent Nora your text.', effect: 'none' as const, confirm: false, sent: true as const }],
      default: null,
      brings: [brought],
      missing: null,
      priority: 'normal' as const,
    };
    const decisionCard = {
      ...draftCard(readDraft, {}),
      kind: 'decision' as const,
      askMessageId: 'm-ask',
      items: [{ ask: 'Send quotes to Nora.', defaultAction: '', hasDefault: false, reversible: true, deadlinePkt: null, reading }],
    };

    expect(broughtDraftIdsOf(decisionCard)).toEqual([readDraft.id]);
    const dir = directoryOf([readDraft, otherDraft], [decisionCard]);
    expect([...dir.inNeedsYou]).toEqual([readDraft.id]);
    expect(names(listPeople(dir, { ...ALL, tab: 'drafts' }))).toEqual(['Ben Park']);

    // Once that item is answered, its draft is no longer counted as waiting in Needs you.
    const answeredCard = {
      ...decisionCard,
      metadata: { answeredDecisions: { askMessageId: 'm-ask', items: { 0: { choice: 'offered', answeredAt: ago(1) } }, revisions: {} } },
    };
    expect(broughtDraftIdsOf(answeredCard)).toEqual([]);
    expect([...directoryOf([readDraft, otherDraft], [answeredCard]).inNeedsYou]).toEqual([]);

    // On an outbound_draft card whose reading brings the same draft, draftsOfCard excludes it so it never renders twice.
    const outboundWithReading = { ...decisionCard, kind: 'outbound_draft' as const, metadata: { draftId: readDraft.id, draftIds: [readDraft.id] } };
    expect(draftsOfCard(outboundWithReading, [readDraft])).toEqual([]);

    // An approved draft edited before confirming shows the confirmed words in Comms sent history.
    const editedSent = { ...readDraft, state: 'approved' as const, fullText: 'See you Friday.', sentText: 'See you Monday.' };
    expect(buildCommsChat(editedSent)).toMatchObject([{ side: 'out', text: 'See you Monday.', delivery: 'sent' }]);
  });
});

describe('the order of the list', () => {
  const people = [
    // Wrote again just now, and waits since two days
    chat({ id: 'long', contact: 'Ana Long', lines: [[2 * DAY, 'them', 'First'], [9 * HOUR, 'them', 'Again']] }),
    chat({ id: 'day', contact: 'Bo Day', lines: [[DAY, 'them', 'Hello']] }),
    chat({ id: 'new', contact: 'Cem New', lines: [[20, 'me', 'Done']] }),
  ];

  it('sorts by the time each row shows', () => {
    for (const sort of ['newest', 'longest_wait'] as const) {
      const hits = listPeople(directoryOf(people), { ...ALL, sort });
      const waiting = hits.filter(({ person }) => person.next === 'you').map(({ person }) => Date.parse(rowTimes(person, sort).at!));
      expect(waiting).toEqual([...waiting].sort((a, b) => (sort === 'newest' ? b - a : a - b)));
    }
    expect(names(listPeople(directoryOf(people), ALL))).toEqual(['Cem New', 'Ana Long', 'Bo Day']);
    expect(names(listPeople(directoryOf(people), { ...ALL, sort: 'longest_wait' }))).toEqual(['Bo Day', 'Ana Long', 'Cem New']);
  });

  it('names the start of a wait only when it lies well before the last line', () => {
    const wait = { ...only(directoryOf([people[0]!]).people), waitingSince: ago(2 * DAY) };
    expect(rowTimes(wait, 'newest')).toEqual({ at: ago(9 * HOUR), waitingSince: ago(2 * DAY) });
    expect(rowTimes(wait, 'longest_wait')).toEqual({ at: ago(2 * DAY), waitingSince: null });
    expect(rowTimes({ ...wait, waitingSince: ago(9 * HOUR + 20) }, 'newest').waitingSince).toBeNull();
  });
});

describe('search', () => {
  it('finds a name without its accents, a subject and a word inside a message', () => {
    const jose = chat({ id: 'jose', contact: 'José Marín', lines: [[DAY, 'them', 'The export button is missing on the invoices page.'], [5, 'them', 'Ok']] });
    const directory = directoryOf([jose]);
    const find = (query: string) => searchPeople(directory.people, query, directory.items);
    expect(find('jose')[0]).toMatchObject({ found: null });
    expect(find('jose export')[0]!.found).toMatchObject({ itemId: 'jose', messageId: 'jose-m1', fromYou: false });
    expect(find('jose export')[0]!.found!.text).toContain('export button');
    expect(find('jose holiday')).toEqual([]);
  });

  it('finds words inside Markdown marks and link addresses, and shows the matching line without marks', () => {
    const omar = chat({
      id: 'omar',
      contact: 'Omar Lindqvist',
      lines: [
        [DAY, 'them', 'Can you approve **the** *new* `price` list in [the PR](https://github.com/northwind/web/pull/42) today?'],
        [5, 'them', 'Ok'],
      ],
    });
    const directory = directoryOf([omar]);
    const hits = searchPeople(directory.people, 'new price list', directory.items);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.found!.text).toBe('Can you approve the new price list in the PR today?');
    const byUrl = searchPeople(directory.people, 'pull/42', directory.items);
    expect(byUrl).toHaveLength(1);
    expect(byUrl[0]!.found!.text).toBe('Can you approve the new price list in the PR today?');
  });
});

describe('the conversations of a person', () => {
  it('puts a draft under the messages it answers, and alone when there are none', () => {
    const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Thursday?']] });
    const answer = draft({ id: 'answer', contact: 'Dana Reyes' });
    const mail = draft({ id: 'mail', contact: 'Dana Reyes', channel: 'Outlook' });
    const directory = directoryOf([talk, answer, mail]);
    const threads = buildThreads(only(directory.people), directory.items);
    expect(threads.map(({ channelGroup, entries, drafts, next }) => [channelGroup, entries.length, drafts.length, next])).toEqual([
      ['WhatsApp', 1, 1, 'you'],
      ['Email', 0, 1, 'draft'],
    ]);
  });

  it('gives a draft to the mail with its subject, never to the newest one by guess', () => {
    const mails = ['Launch timeline', 'Invoice 42'].map((subject, i) =>
      chat({ id: `mail-${i}`, contact: 'Dana Reyes', channel: 'Outlook', subject, lines: [[(i + 1) * HOUR, 'them', subject]] }));
    const named = draft({ id: 'named', contact: 'Dana Reyes', channel: 'Outlook', text: 'Subject: Re: Invoice 42\n\nPaid today.' });
    const unnamed = draft({ id: 'unnamed', contact: 'Dana Reyes', channel: 'Outlook' });
    const threadsOf = (item: ReturnType<typeof draft>) => {
      const directory = directoryOf([...mails, item]);
      return buildThreads(only(directory.people), directory.items);
    };
    expect(threadsOf(named).find(({ drafts }) => drafts.length)!.subject).toBe('Invoice 42');
    expect(threadsOf(unnamed).find(({ drafts }) => drafts.length)!.entries).toEqual([]);

    const markedMails = ['Launch timeline', 'Re: *Q4* numbers', 'Use `*code*`'].map((subject, i) =>
      chat({ id: `marked-${i}`, contact: 'Dana Reyes', channel: 'Outlook', subject, lines: [[(i + 1) * HOUR, 'them', subject]] }));
    const replyToMarked = draft({ id: 'marked-draft', contact: 'Dana Reyes', channel: 'Outlook', text: 'Subject: Re: *Q4* numbers\n\nLooks right.' });
    const replyToCode = draft({ id: 'code-draft', contact: 'Dana Reyes', channel: 'Outlook', text: 'Subject: Re: Use `*code*`\n\nConfirmed.' });
    const markedThreadsOf = (item: ReturnType<typeof draft>) => {
      const directory = directoryOf([...markedMails, item]);
      return buildThreads(only(directory.people), directory.items);
    };
    const q4Thread = markedThreadsOf(replyToMarked).find(({ drafts }) => drafts.length)!;
    expect(q4Thread.subject).toBe('Re: Q4 numbers');
    expect(q4Thread.entries).toHaveLength(1);
    const codeThread = markedThreadsOf(replyToCode).find(({ drafts }) => drafts.length)!;
    expect(codeThread.subject).toBe('Use *code*');
    expect(codeThread.entries).toHaveLength(1);
  });

  it('opens the one that waits, then a draft, and never the calls first', () => {
    const waits = chat({ id: 'waits', contact: 'Dana Reyes', lines: [[DAY, 'them', 'Hello?']] });
    const mail = chat({ id: 'mail', contact: 'Dana Reyes', channel: 'Outlook', subject: 'Notes', lines: [[HOUR, 'me', 'Here']] });
    const call = chat({ id: 'call', contact: 'Dana Reyes', channel: 'Fathom', subject: 'Weekly', lines: [[5, 'them', 'Notes']], waits: false, waitReason: 'call' });
    const withDraft = [mail, call, draft({ id: 'late', contact: 'Dana Reyes', channel: 'Slack' })];
    const openIn = (items: ReturnType<typeof chat>[], tab: 'all' | 'drafts' = 'all') => {
      const directory = directoryOf(items);
      return threadToOpen(buildThreads(only(directory.people), directory.items), tab)!;
    };
    expect(threadItemId(openIn([waits, ...withDraft]))).toBe('waits');
    expect(threadItemId(openIn([waits, ...withDraft], 'drafts'), 'drafts')).toBe('late');
    expect(threadItemId(openIn(withDraft))).toBe('late');
    expect(threadItemId(openIn([mail, call]))).toBe('mail');
  });

  it('reads the Slack messages of one person as one flow, oldest first', () => {
    const slack = [3, 1, 2].map((n) =>
      chat({ id: `s${n}`, contact: 'Mira Holt', channel: 'Slack', conversationKey: 'D1', lines: [[n * HOUR, 'them', `Message ${n}`]] }));
    const directory = directoryOf(slack);
    const threads = buildThreads(only(directory.people), directory.items);
    expect(threads).toHaveLength(1);
    expect(threadMessages(threads[0]!).map(({ text }) => text)).toEqual(['Message 3', 'Message 2', 'Message 1']);
    // Each waiting message can be answered, the newest first
    const linkedReply = { connectorId: 'slack' as const, generation: 1, recipient: 'Mira Holt', subject: 'x' };
    const open = directoryOf(slack.map((item) => ({ ...item, linkedReply })));
    const [thread] = buildThreads(only(open.people), open.items);
    expect(composerChoices(thread!).map(({ kind, item }) => [kind, item.id])).toEqual([['reply', 's1'], ['reply', 's2'], ['reply', 's3']]);
  });

  it('reads the mails of one thread in a linked account as one conversation, and keeps the draft in it', () => {
    const linkedReply = { connectorId: 'missive' as const, generation: 1, recipient: 'dana@northwind.example', subject: 'Re: Launch' };
    const mail = (id: string, minutesAgo: number, thread: string, more = {}) => chat({
      id, contact: 'Dana Reyes', channel: 'Missive', subject: 'Launch', conversationKey: thread, linkedReply, lines: [[minutesAgo, 'them', `Mail ${id}`]], ...more,
    });
    const answer = draft({ id: 'answer', contact: 'Dana Reyes', channel: 'Missive' });
    const threadsOf = (...items: ReturnType<typeof chat>[]) => {
      const directory = directoryOf(items);
      return buildThreads(only(directory.people), directory.items);
    };
    const [before] = threadsOf(mail('one', HOUR, 'T1'), answer);
    // They write again: the server stops waiting on the first mail and files a new one
    const threads = threadsOf(mail('one', HOUR, 'T1', { state: 'waiting', direction: 'inbound' }), mail('two', 5, 'T1'), answer);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.key).toBe(before!.key);
    expect(threadMessages(threads[0]!).map(({ text }) => text)).toEqual(['Mail one', 'Mail two']);
    expect(composerChoices(threads[0]!).map(({ kind, item }) => [kind, item.id])).toEqual([['draft', 'answer'], ['reply', 'two']]);
    expect(threadsOf(mail('one', HOUR, 'T1'), mail('two', 5, 'T2'))).toHaveLength(2);
  });

  it('shows a draft that was sent until the account has its own copy of it', () => {
    const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Thursday?']] });
    const sent = draft({ id: 'sent', contact: 'Dana Reyes', state: 'approved', minutesAgo: 20, text: 'Thursday works.' });
    const texts = (items: ReturnType<typeof chat>[]) => {
      const directory = directoryOf(items);
      return threadMessages(buildThreads(only(directory.people), directory.items)[0]!).map(({ side, text }) => `${side}: ${text}`);
    };
    expect(texts([talk, sent])).toEqual(['in: Thursday?', 'out: Thursday works.']);
    const later = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Thursday?'], [15, 'me', 'Thursday works, see you.']] });
    expect(texts([later, sent])).toEqual(['in: Thursday?', 'out: Thursday works, see you.']);
    // It went out first, and was marked as sent ten minutes after that
    const marked = { ...sent, updatedAt: ago(5) };
    const reported = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Thursday?'], [15, 'me', 'Thursday works.']] });
    expect(texts([reported, marked])).toEqual(['in: Thursday?', 'out: Thursday works.']);
    expect(texts([later, marked])).toEqual(['in: Thursday?', 'out: Thursday works, see you.']);
    // What was written before the draft says nothing
    const before = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[2 * HOUR, 'me', 'Thursday works.'], [HOUR, 'them', 'Thursday?']] });
    expect(texts([before, marked])).toEqual(['out: Thursday works.', 'in: Thursday?', 'out: Thursday works.']);
  });

  it('archives the open messages and the drafts, and nothing that was put away before', () => {
    const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Thursday?']] });
    const directory = directoryOf([talk, draft({ id: 'answer', contact: 'Dana Reyes' })]);
    const [thread] = buildThreads(only(directory.people), directory.items);
    const { messages, drafts } = itemsToArchive(thread!);
    expect([messages, drafts].map((list) => list.map(({ id }) => id))).toEqual([['talk'], ['answer']]);
  });

  it('names the last message of a chat that was answered from here, and the open ones', () => {
    const mention = (id: string, minutesAgo: number, answeredAgo?: number) => chat({
      id, contact: 'Mira Holt', channel: 'Slack', conversationKey: 'D1', lines: [[minutesAgo, 'them', id]],
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'x', ...(answeredAgo && { answer: { text: 'Yes', at: ago(answeredAgo) } }) },
      ...(answeredAgo && { state: 'archived' as const, updatedAt: ago(answeredAgo) }),
    });
    const named = (...items: ReturnType<typeof chat>[]) => {
      const directory = directoryOf(items);
      return itemsToArchive(buildThreads(only(directory.people), directory.items)[0]!).messages.map(({ id }) => id);
    };
    expect(named(mention('one', 90, 80), mention('two', 60, 50))).toEqual(['two']);
    expect(named(mention('one', 90, 80), mention('two', 60, 50), mention('three', 5))).toEqual(['three']);
    expect(named(mention('one', 90, 80), mention('two', 60))).toEqual(['two']);
  });
});

it('knows someone again by their ID, before a conversation that is with somebody else by now', () => {
  const mail = chat({ id: 'mail', contact: 'Dana Reyes', channel: 'Outlook', lines: [[DAY, 'them', 'Hello']] });
  const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Does Thursday work?']] });
  const before = only(directoryOf([mail, talk]).people);
  const { everyone } = directoryOf([mail, { ...talk, contact: 'Front desk' }]);
  expect([everyone.map(({ name }) => name), findAgain(everyone, before)?.name]).toEqual([['Front desk', 'Dana Reyes'], 'Dana Reyes']);
});

describe('a draft that closed while the operator was in the middle of it', () => {
  const asked = chat({ id: 'asked', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Does Thursday work?']] });
  const answered = chat({ id: 'asked', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Does Thursday work?'], [30, 'me', 'It does.']] });
  const copied = draft({ id: 'copied', contact: 'Dana Reyes', threadId: 'thread-1', minutesAgo: 40 });
  const newer = draft({ id: 'newer', contact: 'Dana Reyes', threadId: 'thread-1', minutesAgo: 5 });

  it('keeps its person under Drafts and All, and changes nothing about who waits', () => {
    const drafts: ListQuery = { ...ALL, tab: 'drafts' };
    const alone = closedMeanwhile(copied, []);
    expect([names(listPeople(alone, drafts)), names(listPeople(alone, ALL)), countTabs(alone)]).toEqual([['Dana Reyes'], ['Dana Reyes'], { waiting_on_you: 0, drafts: 1, all: 1 }]);
    expect([countTabs(closedMeanwhile(copied, [asked])), countTabs(closedMeanwhile(copied, [answered]))]).toEqual([{ waiting_on_you: 1, drafts: 1, all: 1 }, { waiting_on_you: 0, drafts: 1, all: 1 }]);
    expect([closedMeanwhile(copied, [asked]), closedMeanwhile(copied, [answered])].map(({ people }) => only(people).next)).toEqual(['you', 'draft']);
    // It is no draft that waits to be checked
    expect([...waitingDrafts(only(closedMeanwhile(copied, [asked, newer]).people))]).toEqual(['newer']);
    // Someone who was put away comes back for it, and another workspace does not list them
    expect(names(listPeople(closedMeanwhile(copied, [{ ...asked, state: 'archived' }]), ALL))).toEqual(['Dana Reyes']);
    const elsewhere = closedMeanwhile(copied, [], { workspace: 'northwind' });
    expect([elsewhere.people.length, elsewhere.everyone.length]).toEqual([0, 1]);
  });

  it('is there under the same person, also when the server has nothing else of them', () => {
    const before = only(directoryOf([asked, copied]).people);
    expect(only(closedMeanwhile(copied, [asked]).people).id).toBe(before.id);
    expect(only(withHeldDrafts(directoryOf([]), [{ item: copied, person: before, unheard: false }]).people)).toMatchObject({ id: before.id, name: 'Dana Reyes', next: 'draft' });
    // Their first message left the store, which gives them another ID. The one that is still there finds them
    const oldest = chat({ id: 'oldest', contact: 'Dana Reyes', channel: 'Outlook', lines: [[DAY, 'them', 'Hello']] });
    const whole = only(directoryOf([oldest, asked, copied]).people);
    const found = only(withHeldDrafts(directoryOf([asked]), [{ item: copied, person: whole, unheard: false }]).people);
    expect([whole.id, found.id, found.conversations.length]).toEqual(['person_oldest', 'person_asked', 2]);
  });

  it('is with the one that took its place, also where a single name never makes two drafts one person', () => {
    const dana = (id: string, threadId: string, more = {}) => draft({ id, contact: 'Dana', threadId, ...more });
    const [mine, next, other] = [dana('mine', 'thread-1', { minutesAgo: 40 }), dana('next', 'thread-1'), dana('other', 'thread-2', { minutesAgo: 90 })];
    expect(directoryOf([mine, next, other]).people).toHaveLength(3);
    const drafts = (...others: ReturnType<typeof draft>[]) =>
      closedMeanwhile(mine, others).people.map(({ id, conversations }) => [id, conversations.map(({ itemId }) => itemId)]);
    // They stay who they were while it asks, so what is open stays open
    expect(drafts(next, other)).toEqual([['person_mine', ['next', 'mine']], ['person_other', ['other']]]);
    // One that was sent took nobody's place, and neither did one of another context or for somebody else
    for (const stranger of [{ ...next, state: 'approved' as const }, { ...next, workspace: 'northwind' }, { ...next, contact: 'Tom' }]) {
      expect(drafts(stranger).map(([id]) => id).sort()).toEqual(['person_mine', 'person_next']);
    }
  });

  it('never leaves two people with one ID', () => {
    // The chat it stood in turned out to belong to somebody else, who keeps the ID that this made
    const before = only(directoryOf([asked, copied]).people);
    const now = directoryOf([{ ...asked, contact: 'Front desk' }, newer]);
    const directory = withHeldDrafts(now, [{ item: copied, person: before, unheard: false }]);
    for (const list of [directory.people, directory.everyone]) {
      expect(list.map(({ name, id, conversations }) => [name, id, conversations.map(({ itemId }) => itemId)]).sort()).toEqual([
        ['Dana Reyes', 'person_newer', ['newer', 'copied']], ['Front desk', before.id, ['asked']],
      ]);
    }
  });

  it('is no closed one while it waits with somebody else', () => {
    // The address turned out to be shared, so the chat it stood in is no longer theirs
    const before = only(directoryOf([asked, copied]).people);
    const now = directoryOf([{ ...asked, contact: 'Front desk' }, copied]);
    expect(now.people.map(({ id }) => id)).toContain(before.id);
    expect(withHeldDrafts(now, [{ item: copied, person: before, unheard: false }])).toBe(now);
  });

  it('shows in a row what was said last, or else its own words rather than those of the one that took its place', () => {
    const own = draft({ id: 'copied', contact: 'Dana Reyes', threadId: 'thread-1', minutesAgo: 40, text: 'Thursday it is.' });
    const row = (...others: ReturnType<typeof chat>[]) => {
      const person = only(closedMeanwhile(own, others).people);
      return [person.lastLine?.text, rowTimes(person, 'newest').at];
    };
    expect(row(newer)).toEqual(['Thursday it is.', ago(40)]);
    expect(row(answered, newer)).toEqual(['It does.', ago(40)]);
  });

  it('changes nothing while it waits, and is over once it was sent and the slide was answered', () => {
    const held = [{ item: copied, person: directoryOf([copied]).people[0]!, unheard: false }];
    const waits = directoryOf([copied]);
    expect(withHeldDrafts(waits, held)).toBe(waits);
    const sent = (unheard: boolean) => only(closedMeanwhile(copied, [asked], { state: 'approved', unheard }).people).next;
    expect([sent(false), sent(true)]).toEqual(['them', 'draft']);
  });

  it('stands before the one that took its place, in the conversation of that one', () => {
    const mails = ['Launch timeline', 'Invoice 42'].map((subject, i) =>
      chat({ id: `mail-${i}`, contact: 'Dana Reyes', channel: 'Outlook', subject, lines: [[(i + 1) * HOUR, 'them', subject]] }));
    const mail = (id: string, minutesAgo: number, text: string) => draft({ id, contact: 'Dana Reyes', channel: 'Outlook', threadId: 'thread-1', minutesAgo, text });
    // Whichever of the two is the older one
    for (const [copiedAgo, otherAgo] of [[40, 5], [5, 40]] as const) {
      const directory = closedMeanwhile(mail('copied', copiedAgo, 'Paid today.'), [...mails, mail('newer', otherAgo, 'Subject: Invoice 42\n\nPaid yesterday.')]);
      const threads = buildThreads(only(directory.people), directory.items);
      expect(threads.map(({ subject, drafts }) => [subject, drafts.map(({ conversation }) => conversation.itemId)])).toEqual([['Invoice 42', ['copied', 'newer']], ['Launch timeline', []]]);
      expect(composerChoices(threads[0]!).map(({ item }) => item.id)).toEqual(['copied', 'newer']);
    }
  });

  it('comes before the other drafts of its person, wherever it stands', () => {
    const elsewhere = draft({ id: 'elsewhere', contact: 'Dana Reyes', channel: 'Outlook', minutesAgo: 1 });
    const directory = closedMeanwhile(copied, [answered, elsewhere]);
    const threads = buildThreads(only(directory.people), directory.items);
    expect(threads.map(({ channelGroup }) => channelGroup)).toEqual(['WhatsApp', 'Email']);
    expect(['all', 'drafts'].map((tab) => threadToOpen(threads, tab as 'all')!.channelGroup)).toEqual(['WhatsApp', 'WhatsApp']);
  });

  it('keeps Archive from the drafts behind it, which nobody has read', () => {
    const directory = closedMeanwhile(copied, [asked, newer]);
    const { messages, drafts } = itemsToArchive(buildThreads(only(directory.people), directory.items)[0]!);
    expect([messages, drafts].map((list) => list.map(({ id }) => id))).toEqual([['asked'], []]);
  });
});

describe('a reply that went out from here', () => {
  const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'me', 'Ok'], [30, 'them', 'Thursday?']] });
  const messagesOf = (item: ReturnType<typeof chat>) => {
    const directory = directoryOf([item]);
    return threadMessages(buildThreads(only(directory.people), directory.items)[0]!);
  };
  const reply: KeptReply = { itemId: 'talk', text: 'Ok', at: ago(5), before: ownMessageIds(messagesOf(talk)) };

  it('stands in the conversation until a message that was not there before arrives', () => {
    expect(withSentReplies(messagesOf(talk), [reply]).map(({ text }) => text)).toEqual(['Ok', 'Thursday?', 'Ok']);
    const reported = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'me', 'Ok'], [30, 'them', 'Thursday?'], [5, 'me', 'Ok']] });
    expect(withSentReplies(messagesOf(reported), [reply]).map(({ id }) => id)).toEqual(['talk-m1', 'talk-m2', 'talk-m3']);
  });

  it('draws no empty message for a reply whose words another tab holds', () => {
    expect(withSentReplies(messagesOf(talk), [{ ...reply, text: '' }])).toHaveLength(2);
  });

  it('keeps the second of two replies when only the first was reported', () => {
    const second = { ...reply, text: 'And Friday is free.', at: ago(4) };
    const reported = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'me', 'Ok'], [30, 'them', 'Thursday?'], [5, 'me', 'Ok']] });
    expect(withSentReplies(messagesOf(reported), [reply, second]).map(({ text }) => text)).toEqual(['Ok', 'Thursday?', 'Ok', 'And Friday is free.']);
  });

  const linkedReply = { connectorId: 'slack' as const, generation: 1, recipient: 'Mira Holt', subject: 'x' };
  const slack = (id: string, minutesAgo: number, answer?: { text: string; at: string }) => chat({
    id, contact: 'Mira Holt', channel: 'Slack', conversationKey: 'D1', lines: [[minutesAgo, 'them', `Question ${id}`, { external: false }]],
    linkedReply: { ...linkedReply, ...(answer && { answer }) }, ...(answer && { state: 'archived' as const, updatedAt: answer.at }),
  });
  const threadOf = (...items: ReturnType<typeof chat>[]) => {
    const directory = directoryOf(items);
    return buildThreads(only(directory.everyone), directory.items)[0]!;
  };

  it('is kept by the server, so it stands there once, also after a reload', () => {
    const answered = slack('a', HOUR, { text: 'Yes, today.', at: ago(5) });
    const said = threadMessages(threadOf(answered));
    expect(said.map(({ side, text }) => `${side}: ${text}`)).toEqual(['in: Question a', 'out: Yes, today.']);
    const kept: KeptReply = { itemId: 'a', text: 'Yes, today.', at: ago(4), before: new Set() };
    expect(withSentReplies(said, [kept])).toBe(said);
    // On the page it is the same message before and after the server's word
    expect(withSentReplies(threadMessages(threadOf(slack('a', HOUR))), [kept]).at(-1)!.id).toBe(said.at(-1)!.id);
    // A point that names only the conversation leads to the answer
    expect(firstShown(answered)).toBe(said.at(-1)!.id);
    expect(firstShown(slack('a', HOUR))).toBe('a-m1');
    // An answer whose words are gone draws no empty message
    const wordless = slack('a', HOUR, { text: '', at: ago(5) });
    expect([threadMessages(threadOf(wordless)).map(({ text }) => text), firstShown(wordless)]).toEqual([['Question a'], 'a-m1']);
    expect(answeredFromHereAt(threadOf(wordless), [])).toBe(ago(5));
  });

  it('stands there with the press, and the way to answer stays until it is out', () => {
    const outgoing = { id: 'reply-1', text: 'Yes, today.', at: ago(0), goesAt: ago(0) };
    const having = (state: 'waiting' | 'going' | 'unsure' | 'back') =>
      ({ ...slack('a', HOUR), linkedReply: { ...linkedReply, outgoing: { ...outgoing, state } } });
    const seen = (item: ReturnType<typeof having>) => {
      const thread = threadOf(item);
      return [threadMessages(thread).map(({ text, delivery }) => [text, delivery]), thread.next, composerChoices(thread).length, answeredFromHereAt(thread, [])];
    };
    const asked = ['Question a', undefined];
    for (const state of ['waiting', 'going'] as const) {
      expect(seen(having(state)), state).toEqual([[asked, ['Yes, today.', 'pending']], 'them', 1, ago(0)]);
    }
    for (const state of ['unsure', 'back'] as const) expect(seen(having(state)), state).toEqual([[asked], 'you', 1, null]);
    expect(countTabs(directoryOf([having('waiting')]))).toEqual({ waiting_on_you: 0, drafts: 0, all: 1 });
  });

  it('leaves the person on the list, and out of who waits', () => {
    const directory = directoryOf([slack('a', HOUR, { text: 'Yes, today.', at: ago(5) })]);
    expect(countTabs(directory)).toEqual({ waiting_on_you: 0, drafts: 0, all: 1 });
    expect(only(directory.people)).toMatchObject({ next: 'them', lastLine: { fromYou: true, text: 'Yes, today.' } });
    expect(lostConversation(directory, 'a')).toBeNull();
  });

  it('is where things stand while nothing else waits and nobody wrote since', () => {
    const answer = { text: 'Yes, today.', at: ago(5) };
    expect(answeredFromHereAt(threadOf(slack('a', HOUR, answer)), [])).toBe(answer.at);
    // The page knows it before the server's data does
    expect(answeredFromHereAt(threadOf(slack('a', HOUR)), [{ itemId: 'a', text: 'Yes', at: ago(1) }])).toBe(ago(1));
    // An older question is still open, or a new one came
    expect(answeredFromHereAt(threadOf(slack('a', HOUR, answer), slack('b', 2 * HOUR)), [])).toBeNull();
    expect(answeredFromHereAt(threadOf(slack('a', HOUR, answer), slack('b', 1)), [])).toBeNull();
    expect(answeredFromHereAt(threadOf(slack('a', HOUR)), [])).toBeNull();
  });
});

describe('a comment of a teammate', () => {
  it('is one in a shared inbox, and never a message in Slack', () => {
    const variantsOn = (channel: string) =>
      buildCommsChat(chat({ id: 'talk', contact: 'Dana Reyes', channel, lines: [[HOUR, 'them', 'Thursday?', { external: true }], [30, 'Tom Becker', 'I checked it.', { external: false }]] }))
        .map(({ variant }) => variant ?? 'message');
    expect(variantsOn('Missive')).toEqual(['message', 'note']);
    expect(variantsOn('Slack')).toEqual(['message', 'message']);
  });
});

describe('a conversation that was asked for', () => {
  const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Thursday?']] });
  const closedMail = chat({ id: 'mail', contact: 'Dana Reyes', channel: 'Outlook', subject: 'Old', lines: [[9 * DAY, 'them', 'Old']], waits: false, state: 'archived' });

  it('never leads to another one', () => {
    const directory = directoryOf([talk, closedMail, draft({ id: 'sent', contact: 'Tom Becker', state: 'approved' })]);
    expect(lostConversation(directory, 'talk')).toBeNull();
    expect(lostConversation(directory, 'mail')).toMatchObject({ why: 'archived', person: { name: 'Dana Reyes' } });
    // To be read, it opens although it is closed
    expect(lostConversation(directory, 'mail', { closedToo: true })).toBeNull();
    expect(lostConversation(directory, 'nobody-knows')).toEqual({ itemId: 'nobody-knows', person: null, why: 'asking' });
  });

  it('names nobody to go to when everything with that person is closed', () => {
    expect(lostConversation(directoryOf([closedMail]), 'mail')).toMatchObject({ why: 'archived', person: null });
  });
});

describe('who comes next', () => {
  const hits = listPeople(directoryOf([
    chat({ id: 'a', contact: 'Ana One', lines: [[10, 'them', 'Hi']] }),
    chat({ id: 'b', contact: 'Bo Two', lines: [[20, 'me', 'Hi']] }),
    draft({ id: 'c', contact: 'Cem Three', minutesAgo: 30 }),
    chat({ id: 'd', contact: 'Dee Four', lines: [[40, 'them', 'Hi']] }),
  ]), ALL);
  const none = new Set<string>();

  it('is the next one who waits, from the top after the end, then someone with a draft', () => {
    expect(names(hits)).toEqual(['Ana One', 'Bo Two', 'Cem Three', 'Dee Four']);
    expect(nextToAnswer(hits, hits[0]!.person.id, 0, none)?.name).toBe('Dee Four');
    expect(nextToAnswer(hits, hits[3]!.person.id, 3, none)?.name).toBe('Ana One');
    // The open person was answered and left the list: the walk goes on from their place
    expect(nextToAnswer(hits.slice(1), 'person_a', 0, none)?.name).toBe('Dee Four');
    expect(nextToAnswer(hits.slice(1, 3), 'person_a', 0, none)?.name).toBe('Cem Three');
    expect(nextToAnswer(hits.slice(1, 3), 'person_a', 0, new Set(['c']))).toBeNull();
  });
});

describe('older conversations of a person', () => {
  it('join the ones the page has, and none of them opens again', () => {
    const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Thursday?']] });
    const person = { ...only(directoryOf([talk]).people), olderConversations: 2 };
    const [conversation] = person.conversations;
    const older = [
      { ...conversation!, itemId: 'talk', next: 'none' as const },
      { ...conversation!, itemId: 'older', lastActivityAt: ago(9 * DAY), next: 'you' as const },
    ];
    const whole = withOlder(person, older);
    expect(whole.conversations.map(({ itemId, next }) => [itemId, next])).toEqual([['talk', 'you'], ['older', 'none']]);
    expect(whole.olderConversations).toBe(1);
    expect(withOlder(person, [conversation!])).toBe(person);
  });
});
