import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emailAddressIn, groupCommsPeople } from '@dusk/shared/comms-people';
import { readQuestions } from '@dusk/shared/t3-asks';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { withoutFolders } from '../actions/t3-dispatch.js';
import type { WhatsAppMacAdapter } from '../adapters/whatsapp-mac.js';
import {
  classifyStoredCommsItem, collectVaultComms, extractLastMessages, isAutomatedSender, isOperatorSender, looksLikeHtml, openMessages,
  openQuestions, stripHtmlToText,
} from '../collectors/comms.js';
import { asksNothing } from '../collectors/closing-lines.js';
import { itemDeadline } from '../collectors/deadlines.js';
import { repeats } from '../collectors/reports.js';
import {
  checkLiveT3ThreadAskState, evaluateT3ThreadAsks, extractGrantSpecBlocks, hashReplyText, inferCardKindAndPriority, isExplicitAuthCompletion,
  parseClosingBlock,
} from '../collectors/t3.js';
import { restoreThreadLinks } from '../collectors/t3-sign-in-links.js';
import { Store } from '../db.js';
import { linkedItemCard } from '../linked-accounts/index.js';
import { messageReaders } from '../linked-accounts/messages.js';
import { cutText, readableText } from '../long-texts.js';
import { canSafelySupersede, cardResolutions } from '../services/card-dedup.js';
import { isPlainQuestion, ownDefault, readDefaultNote, requiresExplicitAnswer, stepAsksForWords } from '../services/decision-policy.js';
import { formatReplyContextSummary } from '../services/reply-context.js';
import { closedIn, markOf } from '../t3-host/asks.js';
import { asksTheSame, headline, keep, told } from '../t3-host/questions.js';
import { shellThread, type Message } from '../t3-host/types.js';
import type { CommsItem, CommsMessage, InboxCard, RuntimeConfig } from '../types.js';
import { WhatsAppIntake } from '../whatsapp/intake.js';
import { createHarness, minsAgo } from './fixtures/inbox-harness.js';

vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
vi.mock('../collectors/trackers.js', async () => (await import('./fixtures/quiet-sources.js')).quietTrackers('2026-12-20'));
vi.mock('../services/push.js', async () => (await import('./fixtures/quiet-sources.js')).quietPush());

afterEach(() => vi.restoreAllMocks());

const AT = '2026-12-20T10:00:00.000Z';
const MEGABYTES = 3_000_000;
/** A text of about this many characters, made of one piece. */
const filled = (piece: string, chars: number) => piece.repeat(Math.ceil(chars / piece.length));

/** Runs that a pattern written without care reads again from each of their places. */
const RUNS = [
  ' ', '\t', '\r\n', ' \n', 'a', 'a ', 'a-', 'a_', 'a.', 'a/', 'a@', '@', '.', '? ', ', ', '-', '👍',
  '[', '[a](', '<', '</', '<a ', '<style>', '<blockquote>', '~~~json\n', 'a -> b ', 'Did you send it? ',
  '** ', '```\n', 'review ', 'by 5pm ', '10:00 ', 'Mon ',
];
/** Settings of a copy with nothing behind it. */
const NOTHING = { workspaces: [], operatorNames: ['Operator'] } as unknown as RuntimeConfig;

/** The processor time a call takes, in milliseconds. Other work on the computer does not count in it. */
function cost(run: () => unknown): number {
  const before = process.cpuUsage();
  run();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

const said = (text: string, isOperator = false, id = 'm1'): CommsMessage =>
  ({ id, sender: isOperator ? 'Operator' : 'Dana Reyes', isOperator, sentAt: AT, text });
/** A conversation that waits for an answer. */
const talk = (messages: CommsMessage[], channel = 'WhatsApp') => ({
  id: 'c', channel, contact: 'Dana Reyes', subject: 'Hello', preview: '', fullText: messages.map(({ text }) => text).join('\n'),
  conversationKey: 'k', state: 'needs_reply', direction: 'inbound', messages,
}) as unknown as CommsItem;

/** The first text that takes longer than a second. They grow, so a slow rule is named and does not hold up the run. */
function slowText(read: (text: string) => unknown, sizes: number[]): string | null {
  for (const chars of sizes) for (const run of RUNS) {
    const text = `${filled(run, chars)}!x`;
    if (cost(() => read(text)) > 1_000) return `${JSON.stringify(run)} up to ${chars} characters`;
  }
  return null;
}

describe('a text from outside', () => {
  it('stays word for word when it is ordinary', () => {
    const link = `https://id.example/start?request=${'a1'.repeat(4_000)}`;
    const mail = `Hello Dana,\r\n\r\n   - one${' '.repeat(80)}two\n\n\n\n${link}\n${'Word for word. '.repeat(1_000)}👍`;
    expect(readableText(mail)).toBe(mail);
    // A text is counted in characters, and this one has 24,000.
    expect(readableText('👍 '.repeat(12_000))).toBe('👍 '.repeat(12_000));
  });

  it('keeps its start and its end when it has several megabytes', () => {
    const text = readableText(`First line.\n${filled('More words. ', MEGABYTES)}\nNEEDS YOU`);
    expect(text).toMatch(/^First line\.\nMore words\. /);
    expect(text).toContain('\n...[truncated]...\n');
    expect(text).toMatch(/More words\. \nNEEDS YOU$/);
    expect(text.length).toBeLessThan(24_000);
  });

  it('loses only the rest of a run that goes on for thousands of characters', () => {
    expect(readableText(`a${' '.repeat(5_000)}b`)).toBe(`a${' '.repeat(200)}b`);
    // The line still ends, and the one after it keeps its indent.
    expect(readableText(`a${'\r\n'.repeat(5_000)}  b`)).toBe('a\n\n\n  b');
    expect(readableText(`a ${'x'.repeat(10_000)} b`)).toBe(`a ${'x'.repeat(8_191)}… b`);
    // There are no blanks between Chinese words, so a full stop ends one.
    const chinese = '请确认时间。'.repeat(2_000);
    expect(readableText(chinese)).toBe(chinese);
    expect(cutText('a👍b', 3)).toBe('a…');
  });

  it('is the same when it is shortened again', () => {
    for (const run of RUNS) {
      const text = `${filled(run, 100_000)}!x`;
      const once = readableText(text);
      expect(readableText(once) === once, run).toBe(true);
      // A question is known by the text it has in T3 and by what is left of it here.
      expect(hashReplyText(once), run).toBe(hashReplyText(text));
    }
  });
});

describe('a rule reads a hard text in little time', () => {
  const card = (text: string, id: string, over: Partial<InboxCard>) => ({
    id, threadId: 'thread-1', workspace: 'studio', kind: 'decision', status: 'open', priority: 'normal',
    askMessageId: id, askCreatedAt: AT, title: text, summary: text, body: text, metadata: {},
    items: [{ ask: text, rawDefault: null, defaultAction: null, hasDefault: false, reversible: false }], ...over,
  }) as unknown as InboxCard;
  /** The same ask, and once more an hour later. */
  const twice = (text: string, over: Partial<InboxCard> = {}): [InboxCard, InboxCard] =>
    [card(text, 'ask-1', over), card(`${text} b`, 'ask-2', { ...over, askCreatedAt: '2026-12-20T11:00:00.000Z' })];
  const merged = new Map([['thread-1', [{ repository: 'northwind/site', number: 47, state: 'MERGED', title: 'Footer' }]]]);

  /** What has to read a text as it comes. */
  const WHOLE: Record<string, (text: string) => unknown> = {
    'the name of a sender': (text) => [isOperatorSender(text, ['Operator'], 'operator@studio.example'), isAutomatedSender(text)],
    'the person of a conversation': (text) => [emailAddressIn(text), groupCommsPeople([{ id: 'c', workspace: 'studio', channel: 'Email',
      direction: 'inbound', state: 'waiting', contact: text, subject: text, preview: text, fullText: text, sourceFile: null, threadId: null,
      threadLink: null, createdAt: AT, updatedAt: AT }])],
    'a mail in HTML': (text) => [looksLikeHtml(text), stripHtmlToText(text)],
    'the time in a question and in its default': (text) => itemDeadline(text, text, AT),
    'what a question asks for': (text) => [inferCardKindAndPriority('NEEDS YOU', text, false), requiresExplicitAnswer(text), stepAsksForWords(text),
      isPlainQuestion(text), readDefaultNote(text)],
    'the question that goes out with an answer': (text) => formatReplyContextSummary(text),
    'a link to sign in': (text) => cardResolutions(twice(`Sign in to https://id.example/x?a=${text}`, { kind: 'auth_grant' })),
    'a text with links': (text) => restoreThreadLinks(NOTHING, 'thread-1', [`[masked:high-entropy] https://id.example/${text}`]),
    'a question in the form of T3': (text) => {
      // One of more than 60,000 letters is not read at all.
      const asked = readQuestions([{ id: 'q', question: `${text} [masked:token]`, options: [] }]);
      return asked && [keep('r', 'i', asked), headline(asked), told(asked, { q: text }), asksTheSame({ requestId: 'r', mark: '', questions: asked }, asked, true)];
    },
  };
  it.each(Object.entries(WHOLE))('%s', (_, rule) => expect(slowText(rule, [1_000, 20_000, 60_000])).toBeNull());

  /** What reads a question, which is a part of a shortened text. */
  const ASKS: Record<string, (text: string) => unknown> = {
    'a question that replaces another': (text) => canSafelySupersede(...twice(text)),
    'a question about a pull request': (text) => cardResolutions(twice(`Review northwind/site#47 ${text}`), merged),
    'a pull request at the end of a question': (text) => cardResolutions(twice(`${text} review northwind/site#47`), merged),
    'a question that the next report asks again': (text) => twice(text).map(({ items }, i, both) => repeats(items[0], both[1 - i].items[0])),
    'that nothing is needed': (text) => [asksNothing(`none ${text}`), asksNothing(`nothing until ${text}`)],
    'the list below the line that asks': (text) =>
      parseClosingBlock(`RUNNING\nNeeds operator:\n1. ${text}\n2. ${text}\nDefault:\n1. ${text}\n2. ${text}`),
  };
  it.each(Object.entries(ASKS))('%s', (_, rule) => expect(slowText((text) => rule(readableText(text)), [1_000, 10_000])).toBeNull());

  const answered = (question: string, reply: string) => evaluateT3ThreadAsks({
    threadId: 'thread-1', dispatches: new Map(),
    messages: [[question, 'assistant'], [reply, 'user']].map(([text, role], i) =>
      ({ message_id: `m${i}`, thread_id: 'thread-1', role, created_by: role, created_at: `2026-12-20T1${i}:00:00.000Z`, run_id: null, is_streaming: 0, text })),
  });
  /** A rule that has begun to read: a run stands behind the words that it looks for, and an end that does not fit them. */
  const BEGUN: [string, string, (run: string) => unknown][] = [
    ['what a request for access is for', '*', (run) => extractGrantSpecBlocks(`Permission set: Reader\nAccount: a${run}b`)],
    ['what a question means by "above"', 'Reader ', (run) =>
      parseClosingBlock(`Permission set: ${run}\nNEEDS YOU\nNeeds operator: ${'File the grant above. '.repeat(100)}`)],
    ['that access was asked for', 'a-0-', (run) => isExplicitAuthCompletion(`I filed ${run}`)],
    ['the work that a question names', '7', (run) => inferCardKindAndPriority('NEEDS YOU', `[pr #${run}x`, false)],
    ['the links of a question', '[a](http://', (run) => cardResolutions(twice(run), merged)],
    ['the end of a sentence with a time', '?', (run) => itemDeadline(`Reply by 5pm ${run}x`, null, AT)],
    ['a time between marks', '`', (run) => itemDeadline(`Reply by 5pm${run}x`, null, AT)],
    ['a default that waits', ', ', (run) => readDefaultNote(`stop pr till${run};`)],
    ['a default that only waits', 'we will just ', (run) => ownDefault({ hasDefault: false, defaultAction: '', defaultNote: `wait, ${run};` })],
    ['an answer to one of two questions', ' \t', (run) =>
      answered('NEEDS YOU\nNeeds operator: (1) Choose a font; (2) Choose a paper', `[Re:${run}!x`)],
    ['an answer that quotes without an end', 'it said \u201c', (run) => answered('NEEDS YOU\nNeeds operator: Choose a paper.', run)],
    ['an answer to a request for two things', 'approve it and ', (run) => openMessages(talk([said(`${run}.x?`), said('Approved the invoice.', true, 'm2')]), ['Operator'])],
    ['an answer about a call', 'w-', (run) => openMessages(talk([said('Can you approve the budget?'), said(`Approved the call ${run}`, true, 'm2')]), ['Operator'])],
    ['a file that somebody attached', 'please find ', (run) => openQuestions({ conversationKey: 'k', messages: [said(run, true)] }, ['Operator'])],
    ['a folder in what the t3 command said', '"C:/a', (run) => withoutFolders(run)],
    ['that nothing is needed right now', 'right now ', (run) => asksNothing(`none ${run}x`)],
    ['the time in the default of a report', 'by 5pm tomorrow ', (run) => repeats(twice(run)[0].items[0], twice(`Pick it. ${run}`)[1].items[0])],
    ['the end of a mail', '.', (run) => classifyStoredCommsItem(talk([said(`Thanks.\nGet Outlook for a${run}\rx`)], 'Email'), ['Operator'], [])],
  ];
  it.each(BEGUN)('%s', (_, run, read) => expect(cost(() => read(filled(run, 60_000)))).toBeLessThan(1_000));

  it('and names what it means in a few words', () => {
    const [item] = parseClosingBlock(`Permission set: ${filled('Reader ', 60_000)}\nNEEDS YOU\nNeeds operator: File the grant above.`)!.items;
    expect(item.ask).toMatch(/^File the Reader Reader .+\u2026 grant\.$/);
    expect(item.ask.length).toBeLessThan(400);
  });

  it('and takes a long quotation in an answer for no words of the person', () => {
    const quoted = `You said: \u201cNot decided yet. ${filled('The blue paper is thin. ', 3_000)}\u201d`;
    expect(answered('NEEDS YOU\nNeeds operator: Choose a paper.', `${quoted} The blue one.`).unresolvedAsks).toEqual([]);
  });
});

it('is the same reply again when it is very long, whatever its line says beside the question', () => {
  const reply = (about: string) => `[Re: Say "go" | About: ${about} | From your message of 28 December, 15:37 PKT.]\n\n${'Paint the door blue on Thursday. '.repeat(900)}`;
  const long = reply('I recommend the shop\'s own checkout, first for the German shop.');
  expect(hashReplyText(long)).toBe(hashReplyText(reply('The door.')));
  expect(hashReplyText(long)).toBe(hashReplyText(readableText(long)));
  expect(hashReplyText(long)).not.toBe(hashReplyText(`${long}Not yet.`));
});

describe('a message of several megabytes', () => {
  /** Blanks without an end, then a word without one. */
  const hard = (chars: number) => `${' \n'.repeat(chars / 2)}${'-'.repeat(chars)}`;
  const HARD = hard(MEGABYTES);
  const asks = (question: string, run = HARD) => `The report.\n${run}\n\nNEEDS YOU\nNeeds operator: ${question}\nDefault: The first.`;
  /** What is stored of it has nothing in it that is hard to read. */
  const expectShort = (text: string) => {
    expect(text.length).toBeLessThan(24_000);
    expect(readableText(text) === text).toBe(true);
  };

  it('in a thread of T3 on this computer still asks what it ends with', async () => {
    const h = createHarness();
    onTestFinished(h.cleanup);
    // T3 hands out no more than the start and the end of a text, so more of it would only slow its stand-in.
    const run = hard(100_000);
    h.seedThread('hard', 10);
    h.seedMessage('hard-ask', 'hard', 'assistant', asks('Choose a font for the poster.', run), minsAgo(10));
    // More messages came after this one than Dusk reads at first.
    h.seedThread('deep', 5);
    h.seedMessage('deep-ask', 'deep', 'assistant', asks('Choose a paper for the menu.', run), minsAgo(200));
    for (let i = 0; i < 70; i++) h.seedMessage(`deep-${i}`, 'deep', 'assistant', `Step ${i} is done.`, minsAgo(100 - i));
    h.seedThread('named', 3, `Alpha ${'a long title '.repeat(10_000)}`);
    h.seedMessage('named-ask', 'named', 'assistant', 'NEEDS YOU\nNeeds operator: Choose a colour for the door.\nDefault: Blue.', minsAgo(3));
    const { cards } = await h.syncEngine.syncNow(false);
    expect(cards.map((c) => c.items[0].ask).sort()).toEqual([
      'Choose a colour for the door.', 'Choose a font for the poster.', 'Choose a paper for the menu.',
    ]);
    for (const card of cards) {
      expectShort(card.body);
      expect(card.threadTitle!.length).toBeLessThanOrEqual(1_000);
      // Read again just before an answer is sent, it is still the same question.
      expect(await checkLiveT3ThreadAskState(h.config, card.threadId!, card.askMessageId!)).toMatchObject({ status: 'open' });
    }
  });

  it('on a linked machine is read the same way, and an answer is still for all of its words', () => {
    const message = (text: string): Message =>
      ({ id: 'ask', role: 'assistant', text, createdBy: 'agent', createdAt: AT, updatedAt: AT, streaming: false });
    const text = asks('Choose a font for the poster.');
    const mark = markOf(message(text));
    expect(mark.closing!.items.map((item) => item.ask)).toEqual(['Choose a font for the poster.']);
    const filed = { kind: 'closing' as const, askId: 'ask', askAt: AT, content: { body: mark.text! } };
    expect(closedIn(filed, [message(text)])).toBeNull();
    expect(closedIn(filed, [message(text.replace('report', 'plan'))])).not.toBeNull();
    const row = { id: 'thread-1', title: HARD, updatedAt: AT, status: 'idle', providerInstanceId: 'agent', modelSelection: { model: 'm' } };
    expect(shellThread.parse(row).title).toHaveLength(1_000);
  });

  it('in a chat of WhatsApp keeps its start and its end, and says that some is missing', async () => {
    const store = new Store(':memory:');
    onTestFinished(() => store.db.close());
    const say = (id: string, text: string) => ({ id, fromMe: false, sender: 'Dana Reyes', text, sentAt: AT });
    const chat = { id: '15550001111@s.whatsapp.net', name: 'Dana Reyes', alias: null, kind: 'person', lastMessageAt: AT, archived: false };
    const value = [{ chat, messages: [say('m1', `Hello. ${HARD} Can you send the logo?`), say('m2', 'By Friday, please?')] }];
    const intake = new WhatsAppIntake(store, NOTHING, {
      isMac: () => true, installed: () => true, check: async () => ({ ok: true, value: true }),
      listChats: async () => ({ ok: true, value: [chat] }), readConversations: async () => ({ ok: true, value }),
    } as unknown as WhatsAppMacAdapter);
    await intake.connect();
    await intake.setSelection({ allChats: true, chatIds: [] });
    const { items: [item] } = await intake.collect(Date.parse(AT));
    const [long, short] = item.messages!;
    expectShort(long.text);
    expect(long).toMatchObject({ text: expect.stringMatching(/^Hello\.[^]*Can you send the logo\?$/), truncated: true });
    expect(short).not.toHaveProperty('truncated');
    expect(item.state).toBe('needs_reply');
  });

  /** A folder of notes, and what is found in it within two seconds of the processor's time. */
  function notesFolder() {
    const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'long-notes-'));
    onTestFinished(() => fs.rmSync(vaultDir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(vaultDir, 'meetings'));
    const note = (name: string, text: string) => fs.writeFileSync(path.join(vaultDir, 'meetings', `2026-12-20-${name}.md`), text);
    return {
      note,
      chat: (name: string, lines: string) =>
        note(`${name}-whatsapp`, `---\ntitle: "${name} on WhatsApp, 20 December 2026"\n---\n# Chat\n\n~~~text\n${lines}\n~~~\n`),
      items: () => {
        let found: CommsItem[] = [];
        expect(cost(() => { found = collectVaultComms({ ...NOTHING, vaultDir }).items; })).toBeLessThan(2_000);
        return found;
      },
    };
  }

  it('in the notes folder holds up nothing, whatever it is made of', () => {
    const { note, chat, items } = notesFolder();
    const json = (value: unknown) => `~~~json\n${JSON.stringify(value)}\n~~~\n`;
    RUNS.forEach((run, i) => {
      const text = `${filled(run, 5_000)}!x`;
      chat(`dana-${i}`, `[2026-12-20 09:05:00] Dana ${i}: ${text}`);
      note(`team-${i}-missive`, `---\ntitle: "Team ${i} Missive comments"\n---\n# Team\n\n${json({
        external_messages: [{ id: 'm1', delivered_at: Date.parse(AT) / 1000, from_field: { name: text }, preview: text, body: `<p>${text}</p>` }],
      })}`);
      note(`studio-inbox-${1000 + i}`, `---\nsource: zoho-mail\naccount: studio@northwind.example\ntitle: ${text}\n---\n` +
        `- Sender: ${text}\n- Subject: ${text}\n- Received: 2026-12-20 10:22\n\n${json({ htmlContent: `<div>${text}</div>` })}`);
    });
    expect(items().length).toBeGreaterThan(RUNS.length);
  });

  it('is no worse than a chat of ten thousand messages in the notes, of which the last ones are read', () => {
    const { chat, items } = notesFolder();
    const lines = Array.from({ length: 10_000 }, (_, i) => `[2026-12-20 09:05:00] Dana: Did you send poster ${i}?`);
    chat('dana', [...lines, '[2026-12-20 09:06:00] Dana: Can you call me?'].join('\n'));
    expect(items()[0].messages!.at(-1)!.text).toBe('Can you call me?');
  });

  it('gives a to-do of a linked account a short title', () => {
    const card = linkedItemCard({
      connectorId: 'gitlab', externalId: '1', reason: 'Mentioned', title: HARD, where: null, url: null, from: null, updatedAt: AT,
    }, 'studio', AT);
    expect(card.title.length).toBeLessThan(400);
  });
});

describe('what a mail or a chat says', () => {
  it('leaves out the mail that it answers, however often that one was answered before', () => {
    const quoted = `${'<blockquote type="cite"><p>Older words</p>'.repeat(9)}${'</blockquote>'.repeat(9)}`;
    expect(stripHtmlToText(`<p>Friday works.</p>${quoted}<p>Dana</p>`)).toBe('Friday works.\nDana');
    expect(stripHtmlToText(`<p>Friday works.</p>${quoted}`, false)).toContain('Older words');
    // An end without a start, and a start without an end, quote nothing.
    expect(stripHtmlToText('</blockquote><p>One</p><blockquote><p>Two</p>')).toBe('One\nTwo');
  });

  it('keeps the words around a style or a script', () => {
    expect(stripHtmlToText('<style>a{}</style><p>One</p><script>x()</script><p>Two</p>')).toBe('One\nTwo');
    expect(stripHtmlToText('<p>One</p><style>a{}<p>Two</p>')).toContain('Two');
    expect(looksLikeHtml('a <b>bold</b> word')).toBe(true);
    expect(looksLikeHtml('1 < 2 and <a')).toBe(false);
  });

  it.each(['Email', 'Missive'])('leaves it out of a long mail too: %s', (channel) => {
    const own = `${'The new shelf stands in the shop. '.repeat(330)}Thank you.`;
    const mail = `${own}\n\nOn Tue, 15 Dec 2026, Dana Reyes wrote:\n${'> Can you send the old invoice?\n'.repeat(700)}`;
    const note = { htmlContent: mail, external_messages: [{ id: 'm1', delivered_at: 1, from_field: { name: 'Lee Park' }, body: mail }] };
    expect(extractLastMessages(`# Note\n\n~~~json\n${JSON.stringify(note)}\n~~~\n`, channel, ['Operator'])!.attentionText).toBe(own);
  });

  it.each([
    ['Email', '-----Original Message-----'], ['Email', '---------- Forwarded message ---------'],
    ['Missive', '-----Original Message-----'], ['Missive', '---------- Forwarded message ---------'],
  ])('takes a long mail for no notice when the mail under it is one: %s, %s', (channel, mark) => {
    const own = `${'The new shelf stands in the shop. '.repeat(330)}Thank you.`;
    const mail = `${own}\n\n${mark}\n${'This is an automated message.\n'.repeat(700)}`;
    const from = 'dana@northwind.example';
    const json = JSON.stringify({ sender: from, htmlContent: mail, external_messages: [{ id: 'm1', from_field: { address: from }, body: mail }] });
    const read = extractLastMessages(`# Note\n\n~~~json\n${json}\n~~~\n`, channel, ['Operator'])!;
    expect(read.bodyLooksAutomated).toBe(false);
    if (channel === 'Email') expect(read.attentionText).toBe(own);
  });

  it('takes a long mail written into the note itself for no notice either', () => {
    const own = `${'The new shelf stands in the shop. '.repeat(330)}Thank you.`;
    const note = `# Note\n\n- Sender: dana@northwind.example\n\n${own}\n\n---------- Forwarded message ---------\n` +
      'This is an automated message.\n'.repeat(700);
    expect(extractLastMessages(note, 'Email', ['Operator'])).toMatchObject({ attentionText: own, bodyLooksAutomated: false });
  });

  it('takes no list between "please find" and "attached" for a request', () => {
    const files = Array.from({ length: 40 }, (_, i) => `poster ${i}`).join(', ');
    expect(openQuestions({ conversationKey: 'k', messages: [said(`Please find ${files} attached.`, true)] }, ['Operator'])).toEqual([]);
  });

  it('reads a note whose text has a long run of blanks with U+2028 in it', () => {
    const body = `One${'\u00a0'.repeat(150)}\u2028${'\u00a0'.repeat(150)}two`;
    const note = `# Note\n\n~~~json\n${JSON.stringify({ external_messages: [{ id: 'm1', from_field: { name: 'Lee Park' }, body }] })}\n~~~\n`;
    expect(extractLastMessages(note, 'Missive', ['Operator'])!.attentionText).toBe('One two');
  });

  it('tells the questions in hundreds of sentences apart', () => {
    const asked = said(`${'The shelf is blue. '.repeat(320)}Can you send the invoice? Can you confirm the venue?`);
    const open = openMessages(talk([asked, said('I sent the invoice.', true, 'm2')]), ['Operator']);
    expect(open.map(({ asks }) => asks)).toEqual([['Can you confirm the venue?']]);
  });

  it('counts a thousand questions in one message as one', () => {
    const many = Array.from({ length: 1_000 }, (_, i) => `Did you send invoice ${i}?`).join(' ');
    expect(openQuestions({ conversationKey: 'k', messages: [said(many, true)] }, ['Operator'])).toHaveLength(1);
    expect(openMessages(talk([said(many)]), ['Operator']).map(({ asks }) => asks.length)).toEqual([1]);
  });

  it('reads the mails beside one whose sender has an address without an end', async () => {
    const mail = (id: string, address: string) => ({
      id, conversationId: id, from: { emailAddress: { address } }, subject: 'Review', bodyPreview: 'Could you confirm the date?',
      receivedDateTime: AT, isRead: false, isDraft: false,
    });
    const value = [mail('m1', `a@${'.'.repeat(40_000)} `), mail('m2', 'dana@northwind.example')];
    const before = process.cpuUsage();
    const { items } = await messageReaders(() => 1)['outlook-zoho'](
      { connectorId: 'outlook-zoho', via: 'oauth', token: 'made-up', settings: {}, account: null },
      { http: async () => ({ status: 200, body: { value } }), ghApi: async () => null },
    );
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(1_000);
    expect(items.map(({ from }) => from)).toEqual(['dana@northwind.example']);
  });

  it('never takes a name without an end for the operator or for a machine', () => {
    expect(isOperatorSender(`Operator${' '.repeat(400)}x`, ['Operator'])).toBe(false);
    expect(isAutomatedSender(`noreply${' x'.repeat(400)}`)).toBe(false);
    expect([isOperatorSender('Operator', ['Operator']), isAutomatedSender('noreply@northwind.example')]).toEqual([true, true]);
  });
});
