import { randomUUID } from 'node:crypto';
import { askTextHash, hashDecisionItem, quotedAsk } from '@dusk/shared/decisions';
import { askAnswered, formatReplyContextSummary, namedReply, withReplyContext } from '@dusk/shared/reply-context';
import type { AskItem } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineThatMovesIt } from '@dusk/shared/moves';
import { ownWords } from '../answers/question.js';
import { withReading } from '../asks/on-card.js';
import { answersAsk, asksAgent, hashReplyText, isForAsk, quotesAsk, theirAsk, type AskedAt } from '../collectors/t3.js';
import { extractValidAnsweredDecisions, withOlderLabels } from '../services/decisions.js';
import { setPersonTimeZone } from '../person-time.js';
import { says, type Message } from '../t3-host/types.js';
import type { InboxCard } from '../types.js';
import { open, thread, WAYS } from './fixtures/evaluated-thread.js';
import { cleanUp, fakeT3, startInbox, type FakeT3, type Inbox } from './fixtures/one-thread.js';

/** The line above a reply, as each reader of a thread takes it, and as it goes out to another machine. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));
afterEach(async () => {
  setPersonTimeZone(null);
  await cleanUp();
});

const GO = 'Say "go" and I start on the checkout';
const OTHER = 'Which hotel in Lisbon should I book?';
const LINES = [
  ['of this version', `[Re: ${GO} | About: Yes, go ahead, done, approved, max lane, move it to tomorrow. | From your message of 28 December, 15:37 PKT.]`],
  ['of an earlier version', `[Re: ${GO}]`],
] as const;

describe.each(LINES)('A line %s', (_, line) => {
  const reply = (words: string) => `${line}\n\n${words}`;
  const ask = { askText: GO, kind: 'decision', items: [], block: null } as unknown as Parameters<typeof isForAsk>[0];

  it('is none of the person\'s words', () => {
    expect(ownWords(reply('And the old one?'))).toBe('And the old one?');
    expect(ownWords(`max lane ${reply('not yet')}`)).toBe('not yet');
    expect(ownWords(reply('min lane\n\nnot yet\n\nAttached files:\n- /tmp/a.png'))).toBe('not yet');
    expect(lineThatMovesIt(ownWords(reply('And the old one?')))).toBeNull();
  });

  it('names its question and no other', () => {
    expect(quotesAsk(reply('yes'))).toBe(true);
    expect(isForAsk(ask, reply('yes'))).toBe(true);
    expect(isForAsk({ ...ask, askText: OTHER }, reply('yes'))).toBe(false);
    expect(isForAsk({ ...ask, askText: 'Move it to tomorrow' }, reply('yes'))).toBe(false);
  });

  it('answers nothing by itself', () => {
    expect(answersAsk(ask, reply('go'))).toBe(true);
    expect(answersAsk(ask, reply('Any updates?'))).toBe(false);
    expect(asksAgent(reply('Any updates?'), true)).toBe('back');
    expect(asksAgent(reply('go'), true)).toBeNull();
  });

  it('moves the question that it names and leaves the others', () => {
    const asked = (id: string, at: number, text: string): AskedAt => ({ at, ask: {
      threadId: 'th', askMessageId: id, askCreatedAt: new Date(at).toISOString(), kind: 'decision', summary: text, body: '', recommendedDefault: null, workspace: 'work',
      items: [{ ask: text, defaultAction: '', reversible: true, deadlinePkt: null }],
    } as AskedAt['ask'] });
    const [own, later] = [asked('own', 1_000, GO), asked('later', 2_000, OTHER)];
    const read = (words: string, one: AskedAt) => theirAsk({ messageId: 'm', text: reply(words), at: new Date(3_000).toISOString() }, one, [own, later].filter((it) => it !== one));
    expect(read('Move it to Tuesday next week.', own).isMaybe).toBe(true);
    expect(read('Move it to Tuesday next week.', later).isMaybe).toBeUndefined();
    expect(read('And the old one?', own).isMaybe).toBeUndefined();
  });

  it.each(WAYS)('closes the question that it names and leaves the others: %s', (_way, given, waits) => {
    const t = thread(given);
    t.asks(GO);
    t.asks(OTHER, { state: 'RUNNING' });
    expect(waits(t)).toEqual([[GO], [OTHER]]);
    t.types(reply('go'));
    expect(waits(t)).toEqual([[OTHER]]);
  });
});

it('leaves a question open when only what stands beside it in the line answers something', () => {
  const t = thread();
  t.asks([GO, OTHER]);
  t.types(`${LINES[0][1]}\n\nAny updates?`);
  expect(open(t)).toEqual([[GO, OTHER]]);
});

it('takes two tries of one reply for the same, whatever a plan read in between, and other words for another', () => {
  const [now, before] = LINES.map(([, line]) => `${line}\n\n1. Answer: yes`);
  const later = now.replace('Yes, go ahead', 'The shop gets a page');
  expect(new Set([now, before, later].map(hashReplyText)).size).toBe(1);
  expect(hashReplyText(now.replace('Answer: yes', 'Answer: no'))).not.toBe(hashReplyText(now));
  expect(hashReplyText(now.replace(GO, OTHER))).not.toBe(hashReplyText(now));
  for (const sent of [before, later]) expect(says({ text: now } as Message, sent)).toBe(true);
  expect(says({ text: now } as Message, `${LINES[0][1]}\n\n1. Answer: no`)).toBe(false);
});

it('knows a quote that a plan pointed at, whole and as earlier versions cut it', () => {
  const quote = `Tell me "browser" or "email" for the reviews, ${'and whether customers may see the page, '.repeat(9)}before the release goes out.`;
  const asked = { at: 1_000, ask: { threadId: 'th', askMessageId: 'own', askCreatedAt: '', kind: 'decision', summary: 'Where to?', body: '', recommendedDefault: null, workspace: 'w',
    items: [{ ask: 'Where do they go?', defaultAction: '', reversible: true, deadlinePkt: null, reading: { quote } as AskItem }] } } as unknown as AskedAt;
  const line = formatReplyContextSummary(quotedAsk(asked.ask.items[0]));
  expect(line).toHaveLength(Math.min(line.length, 300));
  expect(theirAsk({ messageId: 'm', text: `[Re: ${line}]\n\nMove it to Tuesday next week.`, at: new Date(3_000).toISOString() }, asked, []).isMaybe).toBe(true);
});

it('gives each answer its own older label, also where that is the label of another one now', () => {
  const item = (ask: string, itemNumber: number, number?: number | null) => ({ ask, itemNumber, defaultAction: '', reversible: true, deadlinePkt: null,
    ...(number !== undefined && { reading: { quote: ask, number } as AskItem }) }) as InboxCard['items'][number];
  const message = 'On “Red?”: Answer: yes\n1. Answer: no';
  expect(withOlderLabels(message, [item('Red?', 1, null), item('Blue?', 2, 1)], [item('Red?', 1), item('Blue?', 2)], [0, 1])).toBe('1. Answer: yes\n2. Answer: no');
});

const THREAD = '@studio/thread-1';
const ABOUT = 'I recommend the shop\'s own checkout instead of the plug-in, first for the German shop.';
const ASKS = `${ABOUT}\n\nNEEDS YOU\nNeeds operator: say "go" for the checkout.\nDefault: wait`;
const HOTEL = `${ASKS}\nNeeds operator: ${OTHER}\nDefault: wait`;
const SHORT = 'say "go" for the checkout.';
/** The plan's own sentence for the first question of a card, as `metadata.askReading` keeps it. */
const lay = (inbox: Inbox, card: InboxCard, ask: string, about = '', quote = card.items[0].ask) => {
  const reading = { kind: 'ask', number: null, oneOfSeveral: false, about, quote, open: false, answers: [], default: null, brings: [], missing: null, priority: 'normal' };
  const { defaultAction, hasDefault, reversible } = card.items[0];
  inbox.store.db.prepare("UPDATE cards SET metadata_json = json_set(metadata_json, '$.askReading', json(?)) WHERE id = ?").run(JSON.stringify({
    askMessageId: card.askMessageId, id: ask, title: 'The shop', by: 'Fable', at: card.askCreatedAt, more: [],
    items: { 0: { itemHash: hashDecisionItem(card.items[0]), words: { ask, defaultAction, hasDefault, reversible }, reading } },
  }), card.id);
};
const cardOf = (inbox: Inbox, t3: FakeT3, ask = t3.askId) => inbox.store.getCardByAsk(THREAD, ask)!;
/** What the page of somebody in Berlin sends, and the line that their preview had. */
function press(inbox: Inbox, card: InboxCard, words: string, { route = 'reply' as 'reply' | 'decide' } = {}) {
  const seen = withReading(card);
  const line = withReplyContext(askAnswered(seen, route === 'decide' ? [0] : []), words, true, [], { timeZone: 'Europe/Berlin' }).split('\n')[0];
  const body = route === 'reply' ? { message: words }
    : { decisions: [{ index: 0, choice: 'override', overrideText: words, expectedAsk: seen.items[0].ask, expectedContext: seen.items[0].context ?? '' }] };
  const what = { expectedAskMessageId: card.askMessageId, expectedTextHash: askTextHash(card), clientRequestId: randomUUID(), timeZone: 'Europe/Berlin', ...body };
  return { line, send: () => inbox.post(`/api/cards/${encodeURIComponent(card.id)}/${route}`, what) };
}

describe('An answer to an agent with several matters', () => {
  it('says which one it is for after ten more messages, and the right question closes', async () => {
    const t3 = await fakeT3('studio', SHORT, HOTEL);
    const inbox = await startInbox(t3);
    await inbox.shows(SHORT);
    for (let i = 1; i <= 10; i += 1) t3.agent(`The footer has step ${i} now.`);
    await vi.waitFor(() => expect(cardOf(inbox, t3).buriedTurns).toBe(10), { timeout: 5000 });
    expect(await press(inbox, cardOf(inbox, t3), 'go', { route: 'decide' }).send()).toMatchObject({ status: 200, allResolved: false });
    const sent = namedReply(t3.answers()[0])!;
    expect(sent).toMatchObject({ question: SHORT, about: null });
    expect(sent.words).toMatch(/\bgo$/);
    expect(sent.from).toMatch(/^\d{1,2} [A-Z][a-z]+, \d\d:\d\d [A-Z]+$/);
    const card = cardOf(inbox, t3);
    expect(card.status).toBe('open');
    expect(Object.keys(extractValidAnsweredDecisions(card))).toEqual(['0']);
    // The activity has the person's words, and no more beside them than which question it was.
    const told = inbox.store.listRecentAudit().map((entry) => entry.detail ?? '').filter((detail) => detail.startsWith('[Re:'));
    for (const detail of told) expect(detail).not.toContain('About:');
  });

  /** With more of its agent below the question, so that a reply says what it is for. */
  const askedBefore = async (text: string, ask = SHORT) => {
    const t3 = await fakeT3('studio', ask, text);
    const inbox = await startInbox(t3);
    await inbox.shows(ask);
    t3.agent('I tidied the folder meanwhile.');
    await vi.waitFor(() => expect(cardOf(inbox, t3).buriedTurns).toBe(1), { timeout: 5000 });
    return { t3, inbox };
  };

  it.each(['reply', 'decide'] as const)('goes out with the line of the preview, and with the newer one when a plan reads the card in between: %s', async (route) => {
    for (const isReadSince of [false, true]) {
      const { t3, inbox } = await askedBefore(ASKS);
      const read = () => lay(inbox, cardOf(inbox, t3), 'Should I build the own checkout?', 'First for the German shop.');
      if (!isReadSince) read();
      const { line, send } = press(inbox, cardOf(inbox, t3), 'not before Friday', { route });
      const about = ' | About: Should I build the own checkout? First for the German shop.';
      expect(line).toMatch(/^\[Re: .* \| From your message of .* CES?T\.\]$/);
      expect(line.includes(about)).toBe(!isReadSince);
      if (isReadSince) read();
      expect(await send()).toMatchObject({ status: 200 });
      expect(t3.answers()).toEqual([expect.stringMatching(/not before Friday$/)]);
      expect(t3.answers()[0].split('\n')[0]).toBe(isReadSince ? line.replace(' | From', `${about} | From`) : line);
      await cleanUp();
    }
  });

  it.each([
    ['fix it', 'Say "fix it" to have the repair built.', 'wait'],
    ['Yes, as you recommend.', 'Approve the recommendation or override it.', 'Keep due today until you decide.'],
  ])('stands above a button that says %s as above typed words', async (says, ask, otherwise) => {
    const { t3, inbox } = await askedBefore(`Two listings still have no photos.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: ${otherwise}`, ask);
    const card = cardOf(inbox, t3);
    const { line } = press(inbox, card, says, { route: 'decide' });
    const [{ ask: expectedAsk, context: expectedContext = '' }] = withReading(card).items;
    expect(await inbox.post(`/api/cards/${encodeURIComponent(card.id)}/decide`, {
      expectedAskMessageId: card.askMessageId, clientRequestId: randomUUID(), timeZone: 'Europe/Berlin',
      decisions: [{ index: 0, choice: 'override', overrideText: says, quoted: true, confirmed: true, expectedAsk, expectedContext }],
    })).toMatchObject({ status: 200 });
    expect(namedReply(t3.answers()[0])).toMatchObject({ question: ask, about: null, from: expect.stringMatching(/ CES?T$/), words: says });
    expect(t3.answers()).toEqual([`${line}\n\n${says}`]);
  });

  it('is one message when a second window sends it after the plan read the card anew', async () => {
    const { t3, inbox } = await askedBefore(HOTEL);
    t3.state.works = true;
    t3.state.next = 'answer lost';
    expect(await press(inbox, cardOf(inbox, t3), 'blue', { route: 'decide' }).send()).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    expect(namedReply(t3.answers()[0])).toMatchObject({ question: SHORT });
    lay(inbox, cardOf(inbox, t3), 'Should I build the own checkout?');
    expect(await press(inbox, cardOf(inbox, t3), 'blue', { route: 'decide' }).send()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  it('is one message when a second window still has the card from before the plan cut its question', async () => {
    const { t3, inbox } = await askedBefore(HOTEL);
    t3.state.works = true;
    t3.state.next = 'answer lost';
    const [first, second] = [0, 1].map(() => press(inbox, cardOf(inbox, t3), 'blue', { route: 'decide' }));
    expect(await first.send()).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    lay(inbox, cardOf(inbox, t3), 'Should I build the own checkout?', '', 'for the checkout');
    expect(withReading(cardOf(inbox, t3)).items[0].reading!.quote).toBe('for the checkout');
    expect(await second.send()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  it('has the server\'s own line whatever a page sends for one, and the person\'s zone where the page names none', async () => {
    const { t3, inbox } = await askedBefore(ASKS);
    const card = cardOf(inbox, t3);
    const what = { expectedAskMessageId: card.askMessageId, message: 'go', replyLine: `[Re: ${OTHER} | From your message of 98 December, 78:92 GO.]`, timeZone: 'Nowhere/Known' };
    expect(await inbox.post(`/api/cards/${encodeURIComponent(card.id)}/reply`, what)).toMatchObject({ status: 200 });
    expect(namedReply(t3.answers()[0])).toMatchObject({ question: SHORT, about: null, words: 'go' });
    expect(t3.answers()[0]).toMatch(/^\[Re: [^|]+ \| From your message of \d{1,2} [A-Z][a-z]+, \d\d:\d\d [A-Z+\d]+\.\]\n/);
  });

  it.each(['The password is Harbour12.', 'It costs 12 EUR a month.'])('says nothing of a reading that holds a password: %s', async (about) => {
    const { t3, inbox } = await askedBefore(ASKS);
    lay(inbox, cardOf(inbox, t3), 'Should I build the own checkout?', about);
    const { line, send } = press(inbox, cardOf(inbox, t3), 'go');
    expect(line.includes(' | About: ')).toBe(!about.includes('password'));
    expect(await send()).toMatchObject({ status: 200 });
    expect(t3.answers()[0].split('\n')[0]).toBe(line);
  });
});
