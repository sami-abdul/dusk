import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asCut } from '@dusk/shared/long-text';
import { commsAboutSchema } from '@dusk/shared/schemas';
import { classifyStoredCommsItem } from '../collectors/comms.js';
import { aboutPerson } from '../comms/about.js';
import { LinkedWork } from '../comms/linked-work.js';
import { CommsPeople } from '../comms/people.js';
import { CommsSummaries } from '../comms/summaries.js';
import { Store } from '../db.js';
import { linkedItemCard } from '../linked-accounts/cards.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore } from '../t3-host/asks.js';
import type { ShellThread } from '../t3-host/types.js';
import type { CommsAbout, CommsItem, CommsMessage, RuntimeConfig, TrackerItem, WorkspaceDefinition, Workstream } from '../types.js';

const workspace = (id: string): WorkspaceDefinition => ({
  id, label: id, description: '', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], teamMemberNames: id === 'studio' ? ['Lee Park'] : [],
});
const config = { operatorNames: ['Operator'], workspaces: [workspace('studio'), workspace('northwind')] };

/** Minute 0 is 1 December 2026, 09:00. */
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const DAY = 24 * 60;

let store: Store;
let people: CommsPeople;
let linkedWork: LinkedWork;
let made = 0;

function open(file = ':memory:') {
  store = new Store(file);
  people = new CommsPeople(store, config);
  linkedWork = new LinkedWork(store);
}
beforeEach(() => open());

/** A line is what the contact wrote. `> ` is the operator's. A number in front is the minute, else one after the last. */
type Line = string | [minute: number, line: string];
let clock = 0;
function said(contact: string, lines: Line[]): CommsMessage[] {
  return lines.map((line) => {
    const [minute, text] = typeof line === 'string' ? [++clock, line] : line;
    clock = Math.max(clock, minute);
    const own = text.startsWith('> ');
    const [, sender, rest] = /^@([^:]+): ([^]*)$/.exec(text) ?? [, own ? 'Operator' : contact, text.replace(/^> /, '')];
    return { id: `m${++made}`, sender: sender!, isOperator: own, sentAt: at(minute), text: rest! };
  });
}

/** Stores a conversation, with the state the rules give it. */
function chat(contact: string, lines: Line[], patch: Partial<CommsItem> = {}): CommsItem {
  const messages = said(contact, lines);
  const last = messages.at(-1)!;
  const channel = patch.channel ?? 'WhatsApp';
  const n = ++made;
  const base: CommsItem = {
    id: `comm_${n}`, workspace: 'studio', channel, direction: 'inbound', state: 'needs_reply', contact, subject: contact,
    conversationKey: channel === 'WhatsApp' ? `whatsapp-mac:49170${1_000_000 + n}@s.whatsapp.net` : `email:ops@studio.example:plan ${n}:${n}@northwind.example`,
    preview: `${last.sender}: ${last.text}`, fullText: last.text, messages, sourceFile: null, threadId: null, threadLink: null,
    lastInboundAt: messages.findLast((message) => !message.isOperator)?.sentAt ?? null, lastActivityAt: last.sentAt,
    createdAt: last.sentAt!, updatedAt: last.sentAt!, ...patch,
  };
  const item = { ...base, ...classifyStoredCommsItem(base, config.operatorNames, ['Lee Park']), ...patch };
  store.upsertCommsItem(item);
  return item;
}
/** One message as a linked Slack account stores it: by itself, and marked as one among colleagues. */
const linkedSlack = (contact: string, line: string, minute: number, patch: Partial<CommsItem> & { conversationKey: string }): CommsItem => chat(contact, [[minute, line]], {
  channel: 'Slack', linkedReply: { connectorId: 'slack', generation: 1, recipient: patch.conversationKey, subject: '' },
  messages: said(contact, [[minute, line]]).map((message) => ({ ...message, external: false })), ...patch,
});
const draft = (contact: string, text: string, minute: number, patch: Partial<CommsItem> = {}): CommsItem => {
  const item: CommsItem = {
    id: `draft_${++made}`, workspace: 'studio', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review', contact,
    subject: `Draft reply for ${contact}`, preview: text, fullText: text, sourceFile: null, threadId: 'thread-hq', threadLink: 't3-thread://v2/env/thread-hq',
    createdAt: at(minute), updatedAt: at(minute), ...patch,
  };
  store.upsertCommsItem(item);
  return item;
};
const thread = (threadId: string, title: string, patch: Partial<Workstream> = {}): Workstream => ({
  id: threadId, workspace: 'studio', title, threadId, threadLink: `t3-thread://v2/env/${threadId}`, status: 'idle', activeProvider: '', activeModel: '',
  lane: 'unknown', blockedOnMeCount: 0, waitingOnOthersCount: 0, runningWorkersCount: 0, itemCount: 0, compactionRisk: false, openPrs: [],
  blockedOnMeSummary: [], waitingOnOthersSummary: [], runningSummary: [], lastActivityAt: at(0), ...patch,
});
const issue = (issueKey: string, title: string, patch: Partial<TrackerItem> = {}): TrackerItem => ({
  id: issueKey, source: 'linear', workspace: 'studio', issueKey, title, stateName: 'In Progress', stateGroup: 'started', priority: 'normal',
  assigneeName: null, ownerBucket: 'others', dueDate: null, isOverdue: false, isDueToday: false, url: `https://tracker.example/${issueKey}`,
  projectName: null, updatedAt: at(0), ...patch,
});

function about(id: string | { id: string }): CommsAbout {
  const answer = aboutPerson(typeof id === 'string' ? id : id.id, { store, people, summaries: new CommsSummaries(store), linkedWork, config, hiddenGroups: () => new Set() });
  // The page checks nothing, so the shape is held here.
  return commsAboutSchema.parse(answer);
}
const texts = (points: { text: string }[]) => points.map(({ text }) => text);
const fact = (of: CommsAbout, label: string) => of.facts.filter((entry) => entry.label === label).map(({ value, at: time }) => (time ? [value, time] : [value]));

describe('where things stand with a person', () => {
  it('quotes the one thing they asked, with the message it came from', () => {
    const item = chat('Dana Reyes', ['> The plan is online.', 'Thanks!', [30, 'Can you send me the invoice for March?']]);
    const said = about(item);
    expect(said.status).toEqual({
      line: 'They asked: “Can you send me the invoice for March?” You have not answered.', since: at(30), tone: 'attention',
    });
    expect(said.waitingOnYou).toEqual([{
      id: expect.any(String), text: 'Can you send me the invoice for March?', at: at(30), itemId: item.id, messageId: item.messages![2].id,
    }]);
    expect(said).toMatchObject({ waitingOnThem: [], draft: null, calls: { next: null, last: null }, work: [], summary: null });
  });

  it.each([
    ['German', 'Kannst du mir die Rechnung für März schicken?', 'Ist gerade raus.', 'Danke dir, schönes Wochenende!'],
    ['Spanish', '¿Me puedes mandar la factura de marzo?', 'Acabo de enviarla.', '¡Perfecto, muchas gracias!'],
    ['French', 'Tu peux m’envoyer la facture de mars ?', 'Je viens de l’envoyer.', 'Super, merci beaucoup !'],
    ['Arabic', 'هل يمكنك إرسال فاتورة مارس؟', 'أرسلتها للتو.', 'شكراً جزيلاً!'],
    ['Japanese', '3月の請求書を送ってもらえますか？', '先ほど送りました。', 'ありがとうございます！'],
    ['Hindi', 'क्या आप मार्च का बिल भेज सकते हैं?', 'अभी भेज दिया।', 'धन्यवाद!'],
  ])('follows a conversation in %s: asked, answered, closed', (_language, ask, answer, thanks) => {
    const open = about(chat('Dana Reyes', [ask]));
    expect(open.status.line).toBe(`They asked: “${ask}” You have not answered.`);
    expect(texts(open.waitingOnYou)).toEqual([ask]);
    expect(about(chat('Ida Holm', [ask, `> ${answer}`]))).toMatchObject({
      status: { line: 'You wrote last. They have not answered.', tone: 'calm' }, waitingOnYou: [], waitingOnThem: [],
    });
    expect(about(chat('Max Vogel', [ask, `> ${answer}`, thanks]))).toMatchObject({
      status: { line: 'Their last message needs no answer.', since: null }, waitingOnYou: [],
    });
  });

  it('splits two questions in one unanswered message and clears them in first look once you write back', () => {
    const open = chat('Dana Reyes', ['Can you send the invoice? And when do we launch?']);
    expect(about(open).waitingOnYou.map((p) => p.text)).toEqual([
      'Can you send the invoice?',
      'And when do we launch?',
    ]);
    const replied = chat('Ida Holm', ['Can you send the invoice? And when do we launch?', '> The invoice is attached.']);
    expect(about(replied)).toMatchObject({
      status: { line: 'You wrote last. They have not answered.', tone: 'calm' },
      waitingOnYou: [],
    });
  });

  it('reads short messages in a row as one thing, and a reminder as another', () => {
    const item = chat('Dana Reyes', ['Hola', 'El acceso no funciona', '¿Lo puedes mirar?', [2 * DAY, '¿Hay novedades?']]);
    const said = about(item);
    expect(said.waitingOnYou.map(({ text, at: time, messageId }) => [text, time, messageId])).toEqual([
      ['El acceso no funciona. ¿Lo puedes mirar?', item.messages![1].sentAt, item.messages![1].id],
      ['¿Hay novedades?', at(2 * DAY), item.messages![3].id],
    ]);
    expect(said.status.line).toBe('2 things wait for you.');
    // A greeting alone still waits.
    expect(about(chat('Ida Holm', ['Hallo!'])).status.line).toBe('They wrote: “Hallo!” You have not answered.');
  });

  it('shows the question of a long mail, not its first lines', () => {
    const story = 'We moved to the new office last week and the team is slowly settling in. '.repeat(4);
    expect(texts(about(chat('Dana Reyes', [`${story}Could you send the invoice again? Best, Dana`], { channel: 'Email' })).waitingOnYou))
      .toEqual(['Could you send the invoice again?']);
    // The same in short messages, and in one sentence that never ends.
    const lines = ['The shop is slow since the update of last night, in every browser we have.', 'The page with the orders does not open on the phone at all.',
      'Clearing the cache changed nothing, and neither did a new start of the server.'];
    const slow = about(chat('Ida Holm', [...lines, 'Can you roll it back tonight?']));
    expect(slow).toMatchObject({ status: { line: 'They asked: “Can you roll it back tonight?” You have not answered.' }, waitingOnYou: [{ text: 'Can you roll it back tonight?' }] });
    const long = about(chat('Lena Falk', [`We tried two browsers and three laptops, and the page with the orders stays empty on all of them and also on the phone, so can you roll the update back tonight?`]));
    expect(long.status.line).toMatch(/^They asked: “….*on the phone, so can you roll the update back tonight\?” You have not answered\.$/);
    expect(long.status.line.length).toBeLessThan(170);
  });

  it('keeps a question that stands in one sentence with small talk', () => {
    const item = chat('Dana Reyes', ['Hey, how are you, can you send me the invoice? Thanks a lot.']);
    expect(about(item)).toMatchObject({
      status: { line: 'They asked: “Hey, how are you, can you send me the invoice? Thanks a lot.” You have not answered.' },
      waitingOnYou: [{ text: 'Hey, how are you, can you send me the invoice? Thanks a lot.' }],
    });
    for (const [lines, open] of [
      [['Hola, ¿qué tal? ¿Has podido mirar el contrato?'], '¿Has podido mirar el contrato?'],
      [['Привет, как дела? Когда будет готов логотип?'], 'Когда будет готов логотип?'],
      [['Did you see my mail about the poster?', '??'], 'Did you see my mail about the poster?'],
    ] as const) expect(texts(about(chat(`Person${++made} Family`, [...lines])).waitingOnYou), open).toEqual([open]);
    // You answered by email. The chat does not know that.
    chat('Dana Reyes', ['> The invoice is attached.'], { channel: 'Email' });
    expect(about(item).status.line).toBe('They asked: “Hey, how are you, can you send me the invoice? Thanks a lot.” You wrote since, but this is still open.');
  });

  it('names who asked in a group, and links no work by the name of the group', () => {
    store.replaceWorkstreams([thread('t1', 'Launch crew: website')]);
    const item = chat('Launch crew', ['@Dana Reyes: Kommt das Plakat heute?', '@Ida Holm: Ich brauche es auch.'],
      { conversationKey: 'whatsapp-mac:1203630001@g.us', subject: 'Launch crew (group)' });
    const said = about(item);
    expect(texts(said.waitingOnYou)).toEqual(['Dana Reyes: Kommt das Plakat heute?', 'Ida Holm: Ich brauche es auch.']);
    expect(said.status.line).toBe('2 things in this chat wait for you.');
    expect(fact(said, 'Who writes here')).toEqual([['Dana Reyes, Ida Holm']]);
    const answer = draft('Launch crew', 'Das Plakat kommt morgen.', 60);
    expect(about(item).work).toEqual([]);
    store.updateCommsState(answer.id, 'archived');
    store.updateCommsState(item.id, 'archived');
    expect(about(item)).toMatchObject({ status: { line: 'This is closed. Nobody waits for an answer.', tone: 'calm' }, waitingOnYou: [] });
  });

  it('says that a teammate asked, not the person', () => {
    const messages = said('Dana Reyes', ['Thanks!', '@Lee Park: Operator, can you approve the budget?'])
      .map((message, index) => ({ ...message, external: index === 0 }));
    expect(about(chat('Dana Reyes', ['Thanks!'], { channel: 'Missive', conversationKey: 'missive:1', messages })).status.line).toBe('Lee Park asked: “Operator, can you approve the budget?” You have not answered.');
  });

  it('says why nobody has the next move', () => {
    const line = (patch: Partial<CommsItem>, contact = `Person${++made} Family`) =>
      about(chat(contact, ['Hello'], { state: 'waiting', ...patch })).status.line;
    expect(line({ waitReason: 'handled_by_team' })).toBe('Your team answered. Nobody waits for you.');
    expect(line({ waitReason: 'automated' })).toBe('The last message came from a machine. It needs no answer.');
    expect(line({ waitReason: 'bridge_stub' })).toBe('Dusk cannot show the last message, such as a photo or a voice note. Open the app to see it.');
    expect(line({ waitReason: 'resolved_by_reconciler' })).toBe('This was answered already. Nobody waits for you.');
    expect(line({ waitReason: 'for_someone_else' })).toBe('The last message was for somebody else. Nobody waits for you.');
    // Answered in the app itself: the account only says that it is no longer open.
    expect(line({ waitReason: null })).toBe('Nobody waits for an answer.');
  });

  it('shows open points, status quotes, drafts and calls without Markdown marks, reading each text once', () => {
    const item = chat('Dana Reyes', ['Can you approve **the new price list** in `prices.csv`, see [the plan](https://plan.northwind.example)?']);
    const said = about(item);
    expect(said.status.line).toBe('They asked: “Can you approve the new price list in prices.csv, see the plan?” You have not answered.');
    expect(texts(said.waitingOnYou)).toEqual(['Can you approve the new price list in prices.csv, see the plan?']);
    // Marks inside code stay literal and are not read a second time when the status quotes the open point.
    const quoted = about(chat('Ida Holm', ['Can you keep `**bold**` in the template?']));
    expect(quoted.status.line).toBe('They asked: “Can you keep **bold** in the template?” You have not answered.');
    expect(texts(quoted.waitingOnYou)).toEqual(['Can you keep **bold** in the template?']);
    const pending = draft('Dana Reyes', 'Hi Dana, here is **the new price list** in `prices.csv`.', 40);
    expect(about(pending).draft?.line).toBe('Hi Dana, here is the new price list in prices.csv.');
    chat('Dana Reyes', ['Notes'], {
      channel: 'Calls', state: 'waiting', waitReason: 'call', conversationKey: null, sourceFile: '2026-12-01-call.md',
      subject: 'Dana Reyes · 2026-12-01', preview: 'Dana wants **the new price list** by `Friday`.', messages: [],
    });
    expect(about(item).calls.last?.line).toBe('Dana wants the new price list by Friday.');
  });
});

describe('what you asked that they did not answer', () => {
  const unanswered = (...lines: Line[]) => texts(about(chat(`Person${++made} Family`, lines)).waitingOnThem);

  it('keeps a question until they answer it', () => {
    const item = chat('Dana Reyes', ['> Hi Dana, how are you? Could you share the numbers for March?']);
    expect(about(item)).toMatchObject({
      status: { line: 'You asked: “Could you share the numbers for March?” They have not answered.', since: item.lastActivityAt, tone: 'calm' },
      waitingOnThem: [{ text: 'Could you share the numbers for March?', at: item.lastActivityAt, itemId: item.id, messageId: item.messages![0].id }],
    });
    expect(unanswered('> ¿Me mandas el logo?')).toEqual(['¿Me mandas el logo?']);
    expect(unanswered('> هل يمكنك إرسال الشعار؟')).toEqual(['هل يمكنك إرسال الشعار؟']);
    expect(unanswered('> Can you send me the logo?', 'How much is the poster?')).toEqual(['Can you send me the logo?']);
    expect(unanswered('> Can you send me the logo?', 'Sure, tomorrow.')).toEqual(['Can you send me the logo?']);
    expect(unanswered('> Can you send me the logo?', 'Guten Morgen!')).toEqual(['Can you send me the logo?']);
    expect(unanswered('> Can we meet on Friday?', 'Hey, yes, Friday')).toEqual([]);
    expect(unanswered('> Can you send me the logo?', 'Just sent it.')).toEqual([]);
    expect(unanswered('> Kannst du mir das Logo schicken?', 'Ist gerade raus.')).toEqual([]);
  });

  it('leaves out what a later message may have answered', () => {
    expect(unanswered('> Can you send me the logo? Could you share the numbers for March?', 'Here are the numbers.')).toEqual(['Can you send me the logo?']);
    // Nobody can tell which of the two this answers.
    expect(unanswered('> ¿Me mandas el logo? ¿Y cuándo quieres empezar?', 'El lunes.')).toEqual([]);
    // One message can answer and ask.
    for (const [ask, answer] of [
      ['Bis wann brauchst du es?', 'Bis Freitag. Und kommt das Plakat auch?'], ['When do you need it?', 'By Friday, and is the poster ready?'],
      ['いつまでに必要ですか？', '金曜日までに。ポスターもありますか？'],
    ]) expect(unanswered(`> ${ask}`, answer), ask).toEqual([]);
    for (const back of ['By the way, did you pay the invoice?', 'Operator, which logo?', 'Sorry, who is this?']) expect(unanswered('> Can you send me the logo?', back), back).toEqual(['Can you send me the logo?']);
    // What comes right after a question can answer it, whatever it names. Something to be done is not done with that.
    for (const [ask, answer] of [
      ['When is the poster printed?', 'The printers have it on Monday.'], ['How did the meeting go?', 'The client was happy.'], ['Is the poster ready?', 'Not yet.'],
      ['Could you tell me who picks it up?', 'Max has a car.'], ['¿A qué hora empezamos?', 'A las once.'],
    ]) expect(unanswered(`> ${ask}`, answer), ask).toEqual([]);
    expect(unanswered('> Can we meet on Friday?', 'Which Friday?', '> The 18th.', '👍')).toEqual([]);
    expect(unanswered('> Can you send me the logo?', 'The poster is printed.')).toEqual(['Can you send me the logo?']);
    expect(unanswered('> Can you send me the logo? And when is the poster printed?', 'The logo is attached.')).toEqual(['And when is the poster printed?']);
    expect(unanswered('> Can you send me the logo?', '[Photo]')).toEqual([]);
    expect(unanswered('> Can you send me the logo?', '[Sticker]')).toEqual(['Can you send me the logo?']);
  });

  it('takes a yes for the answer it is, only to what was asked just before', () => {
    for (const yes of ['👍', 'Perfect', 'Noted, thanks', 'Yes, thank you!', 'Perfecto, gracias', 'Alles klar, danke']) expect(unanswered('> Can we meet on Friday?', yes), yes).toEqual([]);
    expect(unanswered('> Can we meet on Friday?', '> At ten?', '👌')).toEqual([]);
    expect(unanswered('> Can you send me the logo?', 'Thanks for the update!')).toEqual(['Can you send me the logo?']);
    expect(unanswered('> Kannst du mir das Logo schicken?', 'Danke dir!')).toEqual(['Kannst du mir das Logo schicken?']);
    expect(unanswered('> Can you send me the logo?', 'The poster is great.', '> I changed its colours too.', 'Perfect')).toEqual(['Can you send me the logo?']);
  });

  it('counts the answer of a teammate the chat is with, and of anyone in a group', () => {
    const lines: Line[] = ['> Can you send me the logo?', '@Lee Park: Just sent it.', '> Great, I will use it today.'];
    const lee = about(chat('Lee Park', lines));
    expect(lee.waitingOnThem).toEqual([]);
    expect(fact(lee, 'They last wrote')).toEqual([['WhatsApp', expect.any(String)]]);
    const group = about(chat('Launch crew', ['@Dana Reyes: Hello', ...lines], { conversationKey: 'whatsapp-mac:1203630002@g.us', subject: 'Launch crew (group)' }));
    expect(group.waitingOnThem).toEqual([]);
    expect(fact(group, 'Who writes here')).toEqual([['Dana Reyes, Lee Park']]);
    // In a shared inbox a teammate answers for you, not for them.
    const shared = said('Dana Reyes', ['> Can you send me the logo?', '@Lee Park: The poster is on its way to you.']);
    expect(texts(about(chat('Dana Reyes', ['Hello'], { channel: 'Missive', conversationKey: 'missive:1', messages: shared, state: 'waiting', waitReason: 'acknowledged' })).waitingOnThem))
      .toEqual(['Can you send me the logo?']);
  });

  it('keeps your question in a group open while somebody speaks to another one there', () => {
    const group = about(chat('Launch crew', ['> Can you send me the logo?', '@Dana Reyes: @Lee Park can you print the posters?'], {
      conversationKey: 'whatsapp-mac:1203630002@g.us', subject: 'Launch crew (group)', state: 'waiting', waitReason: 'for_someone_else',
    }));
    expect(texts(group.waitingOnThem)).toEqual(['Can you send me the logo?']);
  });

  it('claims nothing about a Slack channel, where only mentions are read', () => {
    const item = linkedSlack('Dana Reyes', 'Operator, which size do you need?', 1, { id: 'linked:9', conversationKey: 'C1', subject: '#launch' });
    store.markReplySent(item.id, 'The large one. When can you send it?', at(5));
    expect(about(item)).toMatchObject({
      status: { line: 'You answered. Dusk sees only messages here that mention you.', since: null, tone: 'calm' }, waitingOnYou: [], waitingOnThem: [],
    });
    // A new mention waits for you. What they said to your question in between is still not known.
    linkedSlack('Dana Reyes', 'Operator, can you check the poster?', 30, { id: 'linked:10', conversationKey: 'C1', subject: '#launch' });
    const later = about(item);
    expect([texts(later.waitingOnYou), texts(later.waitingOnThem)]).toEqual([['Dana Reyes: Operator, can you check the poster?'], []]);
    expect(fact(later, 'Who writes here')).toEqual([['Dana Reyes']]);
  });

  it('leaves out small talk and offers, and nothing else', () => {
    expect(unanswered('> Hey! How are you?')).toEqual([]);
    expect(unanswered('> Hallo, wie geht’s?')).toEqual([]);
    expect(unanswered('> The plan is attached. Let me know if you have any questions.')).toEqual([]);
    for (const offer of ['How are you, Dana?', 'Hello?', 'Wie geht’s? 😊', 'Let me know if you need anything else.', 'Do you have any questions?',
      'If there is anything else, feel free to write me.', 'If you have any further questions, please call me.', 'Please find the invoice attached.',
      'Please don’t hesitate to call.', 'Let me know if I can help.']) expect(unanswered(`> ${offer}`), offer).toEqual([]);
    for (const ask of ['How are you getting on with the logo?', 'Do you have any feedback on the contract draft?', 'If you have any time today, could you review the contract?',
      'Let me know if you want me to start.', 'Could you please see whether the login works?', 'Let me know if we can meet on Friday.',
      'Hi Dana, how are you, could you share the numbers for March?', 'Hallo Dana, wie geht’s, kannst du mir das Logo schicken?',
      'Please send me the logo and let me know if you have any questions.']) expect(unanswered(`> ${ask}`), ask).toEqual([ask]);
    expect(texts(about(chat('Dana Reyes', ['The logo is done. Do you have any feedback on the colours?'])).waitingOnYou))
      .toEqual(['The logo is done. Do you have any feedback on the colours?']);
  });

  it('reads what someone wrote, not the mail quoted below it', () => {
    const quoted = '> Can you send the invoice for March?';
    const sent = chat('Dana Reyes', [`> The invoice is attached.\n\n-----Original Message-----\n${quoted}`], { channel: 'Email' });
    expect(about(sent)).toMatchObject({ status: { line: 'You wrote last. They have not answered.' }, waitingOnThem: [] });
    for (const [name, text] of [
      ['Ida Holm', `Here it is. Is it the right one?\n\nOn Tue, 1 Dec 2026 at 09:00, Operator wrote:\n${quoted}`], ['Max Vogel', `${quoted}\nHere it is. Is it the right one?`],
    ] as const) expect(texts(about(chat(name, [text], { channel: 'Email', messages: said(name, [`@${name}: ${text}`]) })).waitingOnYou), name).toEqual(['Here it is. Is it the right one?']);
  });

  it('takes no link and no plain statement for a question', () => {
    const link = 'https://pay.example/invoice?id=1042';
    for (const statement of [`Here is the invoice: ${link}`, 'We need two more days for the poster.', 'I need to check this with the printer first.']) {
      expect(unanswered(`> ${statement}`), statement).toEqual([]);
    }
    for (const ask of ['I need your signature by Friday.', `Did you see ${link}?`]) expect(unanswered(`> ${ask}`), ask).toEqual([ask]);
    expect(unanswered('> Can you send me the invoice?', `Here it is: ${link}`)).toEqual([]);
    expect(about(chat('Dana Reyes', [`The invoice is at ${link} now`])).status.line).toBe(`They wrote: “The invoice is at ${link} now” You have not answered.`);
  });

  it('knows an answer they gave on another channel', () => {
    const mail = chat('Dana Reyes', ['> Können Sie uns das Logo schicken?', '> Und wann passt Ihnen ein Termin?'], { channel: 'Email' });
    expect(texts(about(mail).waitingOnThem)).toHaveLength(2);
    chat('Dana Reyes', ['Das Logo ist unterwegs.']);
    expect(texts(about(mail).waitingOnThem)).toEqual(['Und wann passt Ihnen ein Termin?']);

    const contract = chat('Ida Holm', ['> Could you send me the signed contract?'], { channel: 'Email' });
    chat('Ida Holm', ['Could you call me about the poster? And which contract do you mean?']);
    expect(texts(about(contract).waitingOnThem)).toEqual(['Could you send me the signed contract?']);
    chat('Ida Holm', ['Here is the contract, can you check it?']);
    expect(texts(about(contract).waitingOnThem)).toEqual([]);
  });

  it('reads one chat that a linked account files message by message, with what was sent from here', () => {
    const slack = (id: string, line: string, minute: number) => linkedSlack('Dana Reyes', line, minute, { id, conversationKey: 'D1', subject: '' });
    const first = slack('linked:1', 'Can you send the logo?', 1);
    store.markReplySent(first.id, 'Sure. Which size do you need?', at(5));
    expect(about(first)).toMatchObject({
      status: { line: 'You asked: “Sure. Which size do you need?” They have not answered.', since: at(5) },
      waitingOnYou: [], waitingOnThem: [{ text: 'Sure. Which size do you need?', at: at(5), itemId: first.id, messageId: null }],
    });
    slack('linked:2', 'The large one.', 9);
    const answered = about(first);
    expect(answered).toMatchObject({
      status: { line: 'They wrote: “The large one.” You have not answered.', since: at(9) }, waitingOnThem: [],
    });
    expect(fact(answered, 'They last wrote')).toEqual([['Slack', at(9)]]);
    expect(fact(answered, 'You last wrote')).toEqual([['Slack', at(5)]]);
    expect(fact(answered, 'In Dusk since')).toEqual([['', at(1)]]);
  });
});

describe('drafts', () => {
  it('says that a draft is ready, was sent back, or belongs to an open question', () => {
    const item = draft('Dana Reyes', 'Hallo Dana, der Termin steht.', 10);
    expect(about(item)).toMatchObject({
      status: { line: 'A draft for them is ready to check. Nothing has been sent.', since: at(10), tone: 'attention' },
      draft: { itemId: item.id, state: 'Ready to check', madeAt: at(10), line: 'Hallo Dana, der Termin steht.' },
    });
    store.recordAudit({ action: 'draft_revision', targetType: 'comms', targetId: item.id, summary: '', detail: null });
    expect(about(item)).toMatchObject({
      status: { line: 'You asked for changes to the draft. Nothing has been sent.' }, draft: { state: 'You asked for changes' },
    });
    // The agent's new version is another draft.
    store.updateCommsState(item.id, 'archived');
    draft('Dana Reyes', '```text\nHallo Dana,\nder Termin am Freitag steht.\n```', 20);
    chat('Dana Reyes', [[30, 'Steht der Termin?']]);
    expect(about(item)).toMatchObject({
      status: { line: 'They asked: “Steht der Termin?” You have not answered. A draft is ready.' },
      draft: { state: 'Ready to check', madeAt: at(20), line: 'Hallo Dana, der Termin am Freitag steht.' },
    });
  });

  it('shows a draft without the marks of the code block it came in', () => {
    const item = draft('Dana Reyes', '```text\nHallo Dana, passt der Freitag?\n```', 10, { state: 'approved', updatedAt: at(12) });
    expect(people.list()[0].lastLine?.text).toBe('Hallo Dana, passt der Freitag?');
    expect(about(item)).toMatchObject({
      status: { line: 'You asked: “Hallo Dana, passt der Freitag?” They have not answered.' }, waitingOnThem: [{ text: 'Hallo Dana, passt der Freitag?' }],
    });
    // The chat has the message too, once it is read again.
    chat('Dana Reyes', [[11, '> Hallo Dana, passt der Freitag?']]);
    expect(texts(about(item).waitingOnThem)).toEqual(['Hallo Dana, passt der Freitag?']);
  });

  it('shows of a draft that was cut off what is known of it', () => {
    const item = draft('Dana Reyes', asCut('Hallo Dana, passt der'), 10);
    expect(people.list()[0].lastLine?.text).toBe('Hallo Dana, passt der');
    expect(about(item).draft?.line).toBe('Hallo Dana, passt der');
  });

  it('counts a draft confirmed as sent as your last word, until they write again', () => {
    const item = draft('Dana Reyes', 'Der Entwurf ist fertig. Passt der Freitag?', 10);
    store.updateCommsState(item.id, 'approved');
    const sent = about(item);
    expect(sent).toMatchObject({ status: { line: 'You asked: “Der Entwurf ist fertig. Passt der Freitag?” They have not answered.' }, draft: null });
    expect(sent.waitingOnThem).toEqual([expect.objectContaining({ text: 'Der Entwurf ist fertig. Passt der Freitag?', messageId: null })]);
    chat('Dana Reyes', [[12, '> Der Entwurf ist fertig. Passt der Freitag?'], [15, 'Ja, passt gut.']]);
    expect(about(item).waitingOnThem).toEqual([]);
    // Sent by email, answered by WhatsApp.
    const mail = draft('Ida Holm', 'Passt der Freitag? Und wo treffen wir uns?', 20, { channel: 'Email' });
    store.updateCommsState(mail.id, 'approved');
    chat('Ida Holm', [[60 * DAY, 'Freitag passt.']]);
    expect(texts(about(mail).waitingOnThem)).toEqual(['Und wo treffen wir uns?']);
    // They wrote about something else while the draft waited for you.
    const late = draft('Lena Falk', 'Can we meet on Friday?', 30);
    chat('Lena Falk', [[33, 'Hello, still there?']]);
    store.updateCommsState(late.id, 'approved');
    expect(about(late)).toMatchObject({
      status: { line: 'They asked: “Hello, still there?” You wrote since, but this is still open.' }, waitingOnThem: [{ text: 'Can we meet on Friday?', messageId: null }],
    });
  });
});

describe('facts, calls and work', () => {
  it('puts one person on three channels together', () => {
    chat('Dana Reyes', [[1, 'Hallo'], [2, '> Hallo Dana!']], { conversationKey: 'whatsapp-mac:491700000001@s.whatsapp.net' });
    const mail = chat('Dana Reyes', [[DAY, '¿Seguimos con el plan?']], { channel: 'Email', conversationKey: 'email:ops@studio.example:plan:dana@northwind.example' });
    chat('Dana Reyes', [[2 * DAY, '> Yes, on Friday.']], { channel: 'Missive', conversationKey: 'missive:9' });
    const said = about(mail);
    expect(said.facts).toEqual([
      { label: 'Channels', value: 'Missive, Email, WhatsApp' },
      { label: 'Email', value: 'dana@northwind.example', href: 'mailto:dana@northwind.example' },
      { label: 'Phone', value: '+491700000001', href: 'tel:+491700000001' },
      { label: 'You answer from', value: 'ops@studio.example' },
      { label: 'They last wrote', value: 'Email', at: at(DAY) },
      { label: 'You last wrote', value: 'Missive', at: at(2 * DAY) },
      { label: 'In Dusk since', value: '', at: at(1) },
    ]);
  });

  it('says nothing about a side that never wrote, and shows no address of a machine', () => {
    const odd = about(chat('dana?bcc=ida@holm.example', ['Hello'], { channel: 'Email' }));
    expect(odd.facts.find(({ label }) => label === 'Email')).toEqual({ label: 'Email', value: 'dana?bcc=ida@holm.example', href: 'mailto:dana%3Fbcc%3Dida@holm.example' });
    const said = about(chat('Dana Reyes', ['Kannst du das prüfen?'], { channel: 'Email', conversationKey: 'email:ops@studio.example:issue 7:notifications@tracker.example' }));
    expect(said.facts.map(({ label }) => label)).toEqual(['You answer from', 'They last wrote', 'In Dusk since']);
  });

  it('finds the last call that is theirs, with the day it was held', () => {
    const call = (title: string, day: string, workspaceId = 'studio') => chat(title, ['We agreed on Friday.'], {
      channel: 'Calls', state: 'waiting', waitReason: 'call', conversationKey: null, workspace: workspaceId, sourceFile: `${day}-call.md`,
      subject: `${title} · ${day}`, preview: 'We agreed on Friday.', messages: [],
    });
    const item = chat('Dana Reyes', ['Hello?']);
    call('Dana Reyes', '2026-11-02');
    const kickoff = call('Kickoff with Dana Reyes', '2026-11-20');
    call('Dana and Lee', '2026-11-25');
    call('Kickoff with Dana Reyes', '2026-11-28', 'northwind');
    expect(about(item).calls).toEqual({
      next: null, last: { itemId: kickoff.id, title: 'Kickoff with Dana Reyes', at: '2026-11-20', line: 'We agreed on Friday.' },
    });
    expect(about(chat('Ida Holm', ['Hello?'])).calls).toEqual({ next: null, last: null });
  });

  it('links only work that is theirs beyond doubt', () => {
    const item = chat('Dana Reyes', ['Hello?']);
    chat('Dana Reyes Lopez', ['Hello?']);
    chat('Dana', ['Hello?']);
    draft('Dana Reyes', 'Hi Dana', 10, { state: 'archived' });
    const pull = { repository: 'studio/site', number: 7, url: 'https://github.example/studio/site/pull/7', state: 'open', waitingOn: null, title: 'Add the landing page' };
    store.replaceWorkstreams([
      thread('thread-hq', 'Studio, everything', { status: 'running', openPrs: [{ ...pull, number: 1, url: 'https://github.example/studio/site/pull/1' }] }),
      thread('t2', "Dana Reyes' landing page", { status: 'needs_you', openPrs: [pull], lastActivityAt: at(5) }),
      thread('t3', 'Dana: poster'),
      thread('t4', 'Dana Reyes Lopez: poster'),
      thread('t5', 'Dana Reyes: website', { workspace: 'northwind' }),
      thread('t6', 'Kostenvoranschlag für DANA REYES', { status: 'failed', lastActivityAt: at(9) }),
    ]);
    store.replaceTrackerItems('linear', [
      issue('ST-1', 'Login for Dana Reyes'), issue('ST-2', 'Poster', { assigneeName: 'Dana Reyes', updatedAt: at(3) }), issue('ST-3', 'Ask Dana'),
      issue('ST-4', 'Login for Dana Reyes', { workspace: 'northwind' }),
    ]);
    const linked = (externalId: string, title: string, from: string | null, url: string) => store.upsertCard(linkedItemCard(
      { connectorId: 'github', externalId, reason: 'Review requested', title, where: null, url, from, updatedAt: at(20) }, 'studio', at(20)));
    linked('9', 'New footer', 'Dana Reyes', 'https://github.example/studio/site/pull/9');
    linked('10', 'New header', 'lee', 'https://github.example/studio/site/pull/10');

    const { work } = about(item);
    expect(work.map(({ kind, title, state }) => [kind, title, state])).toEqual([
      ['thread', 'Kostenvoranschlag für DANA REYES', 'Failed'],
      ['thread', "Dana Reyes' landing page", 'Needs you'],
      ['thread', 'Studio, everything', 'Running'],
      ['issue', 'ST-2 Poster', 'In Progress'],
      ['issue', 'ST-1 Login for Dana Reyes', 'In Progress'],
      ['pull_request', 'New footer', 'Review requested'],
      ['pull_request', 'Add the landing page', 'Open'],
    ]);
    expect(work[0]).toMatchObject({ threadId: 't6', link: 't3-thread://v2/env/t6', at: at(9) });
    // Two people called Dana: a first name links nothing.
    expect(about(people.list().find((person) => person.name === 'Dana')!.id).work).toEqual([]);
  });

  it('keeps the work of two names apart that differ only by a number', () => {
    const both = ['Building Site 12', 'Building Site 14'].map((name) => chat(name, ['Hello?']));
    chat('Building Site 12 #3', ['We agreed on Friday.'], { channel: 'Calls', state: 'waiting', waitReason: 'call', conversationKey: null });
    store.replaceWorkstreams([
      thread('t1', 'Building Site 12: roof'), thread('t2', 'Offer for Building Site (14)', { lastActivityAt: at(5) }), thread('t3', 'Building Site: fence'),
    ]);
    store.replaceTrackerItems('linear', [issue('ST-1', 'Windows for Building Site 14')]);
    expect(both.map((item) => about(item).work.map(({ title }) => title))).toEqual([
      ['Building Site 12: roof'], ['Offer for Building Site (14)', 'ST-1 Windows for Building Site 14'],
    ]);
    // A thread that is named exactly like the chat, with a label between the name and the number.
    const north = [12, 14].map((number) => chat(`Harbour Hall (North) (${number})`, ['Hello?']));
    store.replaceWorkstreams([thread('t4', 'Harbour Hall (North) (12): roof'), thread('t5', 'Harbour Hall 14: fence')]);
    expect(north.map((item) => about(item).work.map(({ title }) => title))).toEqual([['Harbour Hall (North) (12): roof'], ['Harbour Hall 14: fence']]);
  });

  it('knows somebody apart who has only a draft so far', () => {
    const one = chat('Building Site', ['Hello?']);
    const other = draft('Building Site 14', 'The roof is done.', 3);
    chat('Building Site 14', ['We agreed on Friday.'], { channel: 'Calls', state: 'waiting', waitReason: 'call', conversationKey: null });
    store.replaceWorkstreams([thread('t1', 'Building Site 14: roof'), thread('t2', 'Building Site: fence', { lastActivityAt: at(5) })]);
    expect([one, other].map((item) => about(item).work.map(({ title }) => title))).toEqual([['Building Site: fence'], ['Building Site 14: roof']]);
    expect([one, other].map((item) => about(item).calls.last !== null)).toEqual([false, true]);
    // A draft for a group makes nobody of its name. The thread named after the group still names Dana Reyes.
    const dana = chat('Dana Reyes', ['Hello?']);
    chat('Dana Reyes Project', ['@Dana Reyes: Hello?', '@Ida Holm: Hi!'], { conversationKey: 'whatsapp-mac:120363000000000001@g.us' });
    draft('Dana Reyes Project', 'The plan is online.', 4);
    // Neither does a draft that was dropped.
    store.updateCommsState(draft('Dana Reyes Studio', 'The logo is done.', 5).id, 'archived');
    store.replaceWorkstreams([thread('t3', 'Dana Reyes Project: plan'), thread('t4', 'Dana Reyes Studio: logo', { lastActivityAt: at(5) })]);
    expect(about(dana).work.map(({ title }) => title)).toEqual(['Dana Reyes Studio: logo', 'Dana Reyes Project: plan']);
  });

  it('finds the work of somebody who is known only from a call with the number of the meeting in its title', () => {
    store.replaceWorkstreams([thread('t1', 'Offer for Dana Reyes'), thread('t2', 'Dana Reyes 3: poster', { lastActivityAt: at(5) })]);
    store.replaceTrackerItems('linear', [issue('ST-1', 'Login', { assigneeName: 'Dana Reyes' })]);
    const call = chat('Dana Reyes #3', ['We agreed on Friday.'], { channel: 'Calls', state: 'waiting', waitReason: 'call', conversationKey: null });
    expect(about(call).work.map(({ title }) => title)).toEqual(['Dana Reyes 3: poster', 'Offer for Dana Reyes', 'ST-1 Login']);
  });

  it('lists the threads of paired machines, and does not claim to know those of one that is away', () => {
    const live = new EnvironmentAggregator({ t3EnvironmentId: 'laptop', workspaces: [
      { ...config.workspaces[1], threadTitlePatterns: ['Northwind'] }, { ...config.workspaces[0], threadTitlePatterns: ['Dana'] },
    ] } as unknown as RuntimeConfig, new EnvironmentAskStore(store.db), store);
    const row = (id: string, title: string, minute: number, patch: Partial<ShellThread> = {}) => ({
      id, title, status: 'completed', providerInstanceId: 'agent', modelSelection: { model: 'm' }, updatedAt: at(minute), createdBy: 'user', ...patch,
    }) as ShellThread;
    const machine = (id: string, name: string, threads: ShellThread[]) => {
      const adapter = { host: { id, name, kind: 'desktop', activeRoute: 'lan', linkOut: null, enabled: true, addedAt: at(0) }, status: 'online' };
      live.attach(adapter as unknown as T3HostAdapter);
      live.update(id, { type: 'snapshot', threads });
      return adapter;
    };
    const studio = machine('studio-1', 'Studio', [
      row('s1', 'Offer for Dana Reyes', 30, { status: 'running', activeRunId: 'run-1' }), row('s2', 'Poster for Dana', 31), row('s3', 'Northwind: Dana Reyes', 32),
    ]);
    const laptop = machine('laptop', 'Laptop', [row('l1', 'Dana Reyes: invoice', 20), row('l2', 'Call Dana Reyes', 10)]);
    store.replaceWorkstreams([thread('l1', 'Dana Reyes: invoice', { status: 'running', lastActivityAt: at(20) })]);
    linkedWork = new LinkedWork(store, (passes) => live.liveThreads(passes));

    const item = chat('Dana Reyes', ['Hello?']);
    const listed = () => about(item).work.map(({ title, state, threadId, link }) => [title, state, threadId, link]);
    // The thread that the store has too is listed once, as it is now.
    expect(listed()).toEqual([
      ['Offer for Dana Reyes', 'Running', '@studio-1/s1', 't3-thread://v2/studio-1/s1'],
      ['Dana Reyes: invoice', 'Quiet', 'l1', 't3-thread://v2/env/l1'],
      ['Call Dana Reyes', 'Quiet', '@laptop/l2', 't3-thread://v2/laptop/l2'],
    ]);
    studio.status = 'offline';
    expect(listed()[0].slice(0, 2)).toEqual(['Offer for Dana Reyes', 'Studio is offline']);
    studio.host.enabled = false;
    expect(listed().map(([title]) => title)).toEqual(['Dana Reyes: invoice', 'Call Dana Reyes']);
    // Without a connection to it, this device's history says how its thread is.
    laptop.status = 'offline';
    expect(listed().map(([, state]) => state)).toEqual(['Running', 'Laptop is offline']);
  });

  it('sees work that came or changed since the last look, also when another program wrote it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comms-about-'));
    try {
      const file = path.join(dir, 'inbox.sqlite');
      open(file);
      const item = chat('Dana Reyes', ['Hello?']);
      const titles = () => about(item).work.map(({ title }) => title);
      expect(titles()).toEqual([]);
      store.replaceWorkstreams([thread('t1', 'Dana Reyes: poster')]);
      expect(titles()).toEqual(['Dana Reyes: poster']);
      store.replaceWorkstreams([thread('t1', 'Poster'), thread('t2', 'Dana Reyes: logo')]);
      expect(titles()).toEqual(['Dana Reyes: logo']);
      const other = new DatabaseSync(file);
      other.exec("UPDATE workstreams SET title = 'Poster for Dana Reyes', status = 'running' WHERE thread_id = 't1'");
      other.close();
      expect(titles().sort()).toEqual(['Dana Reyes: logo', 'Poster for Dana Reyes']);
      store.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('reads only the conversations of the person it is asked about, among 300 people and 5,000 threads', () => {
  for (let index = 0; index < 304; index++) chat(`Person${index % 300} Family${index % 300}`, ['Kommt das Plakat?']);
  store.replaceWorkstreams(Array.from({ length: 5000 }, (_, index) => thread(`t${index}`, `Größe ${index}: Person${index} Family${index}`)));
  const [person] = people.list();
  const read = vi.spyOn(store, 'readCommsInOrder');
  const said = about(person.id);
  expect(said.waitingOnYou).toHaveLength(2);
  expect(said.work.map(({ title }) => title)).toEqual([`Größe 3: ${person.name}`]);
  expect(read.mock.calls.map(([ids]) => (ids === 'all' ? ids : ids.size))).toEqual([2]);
});
