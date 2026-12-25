import { randomUUID } from 'node:crypto';
import { sentWords } from '@dusk/shared/decisions';
import { READ_DRAFT_PREFIX } from '@dusk/shared/drafts';
import type {
  AskItem,
  AskReading,
  Brought,
  CommsItem,
  CommsPerson,
  CommsPersonConversation,
  InboxCard,
  NeedsOperatorItem,
  OfferedAnswer,
} from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { holdsDraft, judgeDraft } from '../collectors/thread-drafts.js';
import {
  attachMessageLinks,
  broughtDraftIdsForCard,
  contactCompatible,
  contactEmailOfItem,
  findCommsForMessage,
  findDraftForMessage,
  readDraftId,
  syncBroughtDrafts,
} from '../comms/message-for-person.js';
import { Store } from '../db.js';
import {
  anotherMachine,
  at,
  cleanUp,
  database,
  dusk,
  listed,
  ownHistory,
  said,
  type Listed,
  type Said,
} from './fixtures/linked-machine.js';

afterEach(async () => {
  await cleanUp();
});

const chatConv = (more: Partial<CommsPersonConversation> = {}): CommsPersonConversation => ({
  itemId: 'chat-1',
  kind: 'chat',
  channel: 'WhatsApp',
  channelGroup: 'WhatsApp',
  subject: null,
  account: 'operator@northwind.example',
  groupId: 'grp-northwind',
  next: 'you',
  canSend: 'open_app',
  lastActivityAt: at(20),
  ...more,
});

const person = (more: Partial<CommsPerson> = {}): CommsPerson => ({
  id: 'person_1',
  workspace: 'work',
  name: 'Nora Stein',
  kind: 'person',
  next: 'you',
  lastActivityAt: at(20),
  lastLine: null,
  waitingSince: at(15),
  conversations: [chatConv()],
  ...more,
});

const broughtMsg = (more: Partial<Brought> = {}): Brought => ({
  what: 'message',
  to: 'Nora Stein',
  via: 'WhatsApp',
  text: 'Hi Nora, here are the two test quotes for Friday.',
  messageId: 'msg-quote',
  writtenAt: at(5),
  ...more,
});

const sentAnswer = (to: string | null, text: string): OfferedAnswer => ({
  label: 'I sent it',
  says: sentWords(to, text),
  effect: 'none',
  confirm: false,
  sent: true,
});

const readAskItem = (brings: Brought[], more: Partial<AskItem> = {}): AskItem => {
  const msg = brings.find((b) => b.what === 'message');
  return {
    kind: 'do',
    number: null,
    oneOfSeveral: false,
    about: 'Send the quotes to the client.',
    quote: 'Please send the two test quotes to Nora.',
    open: false,
    answers: msg ? [sentAnswer(msg.to, msg.text)] : [],
    default: null,
    brings,
    missing: null,
    priority: 'normal',
    ...more,
  };
};

const cardItem = (ask: string, reading?: AskItem, itemNumber?: number): NeedsOperatorItem => ({
  ask,
  defaultAction: '',
  hasDefault: false,
  reversible: true,
  deadlinePkt: null,
  ...(itemNumber !== undefined && { itemNumber }),
  ...(reading && { reading }),
});

const READING: AskReading = {
  id: 'reading-1',
  title: 'Send test quotes to Nora',
  needsYou: true,
  by: 'Studio',
  at: at(10),
};

const makeCard = (more: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card-1',
  fingerprint: 'fp-1',
  kind: 'decision',
  workspace: 'work',
  groupId: 'grp-northwind',
  priority: 'normal',
  basePriority: 'normal',
  score: 50,
  status: 'open',
  title: 'Send test quotes to Nora',
  summary: 'Please send the two test quotes to Nora.',
  body: 'Please send the two test quotes to Nora.',
  recommendedDefault: null,
  defaultDeadlinePkt: null,
  dueAt: null,
  askMessageId: 'msg-ask',
  reversibleDefault: false,
  items: [cardItem('Send the two test quotes to Nora.', readAskItem([broughtMsg()]))],
  threadId: 'thread-quotes',
  threadTitle: 'Test quotes',
  threadLink: 't3-thread://v2/this-device/thread-quotes',
  sourceRef: null,
  sender: 'Test quotes',
  channel: 'T3 Thread',
  buriedTurns: 0,
  askCreatedAt: at(10),
  updatedAt: at(10),
  snoozedUntil: null,
  resolvedAt: null,
  resolutionNote: null,
  appliedRuleIds: [],
  askReading: READING,
  metadata: {},
  ...more,
});

const makeDraft = (more: Partial<CommsItem> = {}): CommsItem => ({
  id: 'draft-block-1',
  workspace: 'work',
  groupId: 'grp-northwind',
  channel: 'WhatsApp',
  direction: 'outbound_draft',
  state: 'pending_review',
  sourceMessageId: 'msg-quote',
  contact: 'Nora Stein',
  subject: 'Draft reply for Nora Stein',
  preview: 'Hi Nora, here are the two test quotes for Friday.',
  fullText: 'Hi Nora, here are the two test quotes for Friday.',
  sourceFile: null,
  threadId: 'thread-quotes',
  threadLink: 't3-thread://v2/this-device/thread-quotes',
  createdAt: at(5),
  updatedAt: at(5),
  ...more,
});

const makeThread = (id: string, title: string, ...says: [Said['role'], string][]): [Listed, Said[]] => {
  const all: [Said['role'], string][] = [['user', 'Please prepare the message.'], ...says];
  const personAt = at(all.findLastIndex(([role]) => role === 'user'));
  return [
    listed(id, title, { updatedAt: at(says.length), latestUserMessageAt: personAt, latestUserAuthoredMessageAt: personAt }),
    all.map(([role, text], minute) => said(`${id}-${minute}`, role, text, minute)),
  ];
};

describe('findCommsForMessage', () => {
  it('matches by exact email through contactEmailOf, full name, and unique first name in group before workspace', () => {
    const noraGroup = person({
      id: 'p-nora-a',
      name: 'Nora Stein',
      conversations: [chatConv({ itemId: 'chat-nora-a', groupId: 'grp-northwind', channel: 'WhatsApp', channelGroup: 'WhatsApp' })],
    });
    const noraOther = person({
      id: 'p-nora-b',
      name: 'Nora Vale',
      conversations: [chatConv({ itemId: 'chat-nora-b', groupId: 'grp-other', channel: 'Email', channelGroup: 'Email' })],
    });
    const emailByItem: Record<string, string> = { 'chat-nora-b': 'nora.vale@example.test' };
    const scope = { workspace: 'work', groupId: 'grp-northwind', contactEmailOf: (id: string) => emailByItem[id] ?? null };

    // Exact email matches Nora Vale in workspace even though Nora Stein is in the card's group.
    expect(findCommsForMessage('Nora Vale <nora.vale@example.test>', 'Email', [noraGroup, noraOther], scope)?.commsId).toBe(
      'chat-nora-b'
    );
    // Accent/case-folded full name matches unambiguously.
    expect(findCommsForMessage('nora stein', 'WhatsApp', [noraGroup, noraOther], scope)?.commsId).toBe('chat-nora-a');
    // First name alone resolves to the unique Nora inside the card's group.
    expect(findCommsForMessage('Nora', null, [noraGroup, noraOther], scope)?.commsId).toBe('chat-nora-a');
    // Falls back to workspace when the card's group has no chat for that recipient.
    expect(
      findCommsForMessage('Nora Vale', 'Email', [noraGroup, noraOther], { workspace: 'work', groupId: 'grp-empty' })?.commsId
    ).toBe('chat-nora-b');
  });

  it('refuses ambiguous first names unless via narrows them to one person, and never mismatches channel or archived chats', () => {
    const noraWa = person({
      id: 'p-nora-wa',
      name: 'Nora Stein',
      conversations: [chatConv({ itemId: 'chat-nora-wa', channel: 'WhatsApp', channelGroup: 'WhatsApp' })],
    });
    const noraSlack = person({
      id: 'p-nora-sl',
      name: 'Nora Vale',
      conversations: [chatConv({ itemId: 'chat-nora-sl', channel: 'Slack', channelGroup: 'Slack' })],
    });
    const scope = { workspace: 'work', groupId: 'grp-northwind' };

    // Two Noras in the same group with no channel hint -> null (never guesses).
    expect(findCommsForMessage('Nora', null, [noraWa, noraSlack], scope)).toBeNull();
    // Channel hint narrows cleanly to Nora Vale on Slack.
    expect(findCommsForMessage('Nora', 'Slack', [noraWa, noraSlack], scope)?.commsId).toBe('chat-nora-sl');
    // Channel mismatch returns null.
    expect(findCommsForMessage('Nora Stein', 'Email', [noraWa], scope)).toBeNull();
    // Unrecognized channel ("Signal" -> Other) must not match an unrelated "Other" channel chat.
    const otherChat = person({
      id: 'p-ben',
      name: 'Ben Park',
      conversations: [chatConv({ itemId: 'chat-ben-other', channel: 'Telegram', channelGroup: 'Other' })],
    });
    expect(findCommsForMessage('Ben Park', 'Signal', [otherChat], scope)).toBeNull();
    expect(findCommsForMessage('Ben Park', 'Telegram', [otherChat], scope)?.commsId).toBe('chat-ben-other');

    // Archived-only chat returns null so "Open the chat" never lands on an archived notice.
    const archivedOnly = person({
      id: 'p-arch',
      name: 'Dana Reyes',
      conversations: [chatConv({ itemId: 'chat-arch', archived: true })],
    });
    expect(findCommsForMessage('Dana Reyes', 'WhatsApp', [archivedOnly], scope)).toBeNull();

    // Draft-only person (no chat conversation) returns null.
    const draftOnly = person({
      id: 'p-draft',
      name: 'Omar Lindt',
      conversations: [chatConv({ itemId: 'draft-omar', kind: 'draft' })],
    });
    expect(findCommsForMessage('Omar Lindt', 'WhatsApp', [draftOnly], scope)).toBeNull();

    // Channel group match (`#billing`).
    const billing = person({
      id: 'p-billing',
      name: '#billing',
      kind: 'group',
      conversations: [chatConv({ itemId: 'chat-billing', channel: 'Slack', channelGroup: 'Slack' })],
    });
    expect(findCommsForMessage('#billing', 'Slack', [billing], scope)?.commsId).toBe('chat-billing');

    // Group match without the requested channel must NOT fall back to a different person in another group.
    const danaEmailInGroup = person({
      id: 'p-dana-group',
      name: 'Dana Reyes',
      conversations: [chatConv({ itemId: 'chat-dana-email', groupId: 'grp-northwind', channel: 'Email', channelGroup: 'Email' })],
    });
    const danaWaOtherGroup = person({
      id: 'p-dana-other',
      name: 'Dana Smith',
      conversations: [chatConv({ itemId: 'chat-dana-other-wa', groupId: 'grp-other', channel: 'WhatsApp', channelGroup: 'WhatsApp' })],
    });
    expect(findCommsForMessage('Dana', 'WhatsApp', [danaEmailInGroup, danaWaOtherGroup], scope)).toBeNull();
    // If that same person (Dana Reyes) also has a WhatsApp chat in another group, link hers.
    const danaBoth = {
      ...danaEmailInGroup,
      conversations: [
        ...danaEmailInGroup.conversations,
        chatConv({ itemId: 'chat-dana-reyes-wa', groupId: 'grp-other', channel: 'WhatsApp', channelGroup: 'WhatsApp' }),
      ],
    };
    expect(findCommsForMessage('Dana', 'WhatsApp', [danaBoth, danaWaOtherGroup], scope)?.commsId).toBe('chat-dana-reyes-wa');
  });

  it('extracts contact emails from contact or linkedReply.recipient', () => {
    expect(contactEmailOfItem({ contact: 'Nora <nora@northwind.example>' })).toBe('nora@northwind.example');
    expect(
      contactEmailOfItem({
        contact: 'Nora Stein',
        linkedReply: { connectorId: 'missive', generation: 1, recipient: 'nora.stein@northwind.example', subject: 'Quotes' },
      })
    ).toBe('nora.stein@northwind.example');
    expect(contactEmailOfItem({ contact: 'Nora Stein' })).toBeNull();
  });
});

describe('syncBroughtDrafts, findDraftForMessage, and attachMessageLinks', () => {
  it('reuses an existing DRAFT_BLOCK draft without creating a duplicate draft_read_ row', () => {
    const store = new Store(database());
    const existing = makeDraft({ id: 'draft_t3_existing' });
    store.upsertCommsItem(existing);
    const card = makeCard();
    store.upsertCard(card);

    syncBroughtDrafts(store, [card], [person()]);
    const all = store.threadDrafts('thread-quotes');
    expect(all.map((d) => d.id)).toEqual(['draft_t3_existing']);
    expect(findDraftForMessage(card, broughtMsg(), all)?.id).toBe('draft_t3_existing');
    store.close();
  });

  it('creates one deterministic draft_read_ row for quote-block text, stays safe across retireSupersededThreadDrafts, and retires once closed', () => {
    const store = new Store(database());
    const card = makeCard();
    store.upsertCard(card);

    const nora = person({
      conversations: [chatConv({ itemId: 'chat-nora', channel: 'Slack', channelGroup: 'Slack' })],
    });
    // When via is omitted, channel falls back to the matched Comms chat.
    const msg = broughtMsg({ via: null });
    const cardNoVia = makeCard({ items: [cardItem('Send quotes', readAskItem([msg]))] });
    store.upsertCard(cardNoVia);

    syncBroughtDrafts(store, [cardNoVia], [nora]);
    // Running again is idempotent.
    syncBroughtDrafts(store, [cardNoVia], [nora]);

    const expectedId = readDraftId('thread-quotes', cardNoVia.askMessageId, msg);
    expect(expectedId.startsWith(READ_DRAFT_PREFIX)).toBe(true);
    const drafts = store.threadDrafts('thread-quotes');
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      id: expectedId,
      direction: 'outbound_draft',
      state: 'pending_review',
      contact: 'Nora Stein',
      channel: 'Slack',
      sourceMessageId: 'msg-quote',
      fullText: msg.text,
    });

    // T3 sync retiring DRAFT_BLOCK drafts must NOT touch draft_read_ rows.
    store.retireSupersededThreadDrafts([], new Map([['thread-quotes', at(30)]]));
    expect(store.getCommsById(expectedId)?.state).toBe('pending_review');

    // Holding the draft prevents retirement even if the card temporarily disappears.
    store.holdDraft(expectedId, 60_000);
    syncBroughtDrafts(store, [], [nora]);
    expect(store.getCommsById(expectedId)?.state).toBe('pending_review');

    // Releasing the hold lets syncBroughtDrafts archive the unreferenced draft_read_ row.
    store.releaseDraft(expectedId);
    syncBroughtDrafts(store, [], [nora]);
    expect(store.getCommsById(expectedId)?.state).toBe('archived');

    // Finding 1: if the reading returns on the same ask after temporary system retirement, revive to pending_review.
    syncBroughtDrafts(store, [cardNoVia], [nora]);
    expect(store.getCommsById(expectedId)?.state).toBe('pending_review');

    // An operator archive in Comms stays archived across subsequent syncs.
    store.updateCommsState(expectedId, 'archived');
    store.markReadDraftArchivedByOperator(expectedId);
    syncBroughtDrafts(store, [cardNoVia], [nora]);
    expect(store.getCommsById(expectedId)?.state).toBe('archived');
    store.close();
  });

  it('uses the matched Comms person full name on draft_read_ so Comms groups it under their existing chat', () => {
    const store = new Store(database());
    const msg = broughtMsg({ to: 'Nora', via: 'WhatsApp' });
    const card = makeCard({ items: [cardItem('Send quotes', readAskItem([msg]))] });
    store.upsertCard(card);
    syncBroughtDrafts(store, [card], [person({ name: 'Nora Stein' })]);
    const id = readDraftId('thread-quotes', card.askMessageId, msg);
    expect(store.getCommsById(id)?.contact).toBe('Nora Stein');
    store.close();
  });

  it('keeps identical short texts to two different recipients separate', () => {
    expect(contactCompatible('Nora Stein', 'Ben Park')).toBe(false);
    expect(contactCompatible('Nora Stein', 'Nora')).toBe(true);
    const store = new Store(database());
    const msgNora = broughtMsg({ to: 'Nora Stein', text: 'Checking in on the quote.' });
    const msgBen = broughtMsg({ to: 'Ben Park', text: 'Checking in on the quote.' });
    const card = makeCard({
      items: [
        cardItem('Send to Nora', readAskItem([msgNora]), 1),
        cardItem('Send to Ben', readAskItem([msgBen]), 2),
      ],
    });
    store.upsertCard(card);
    syncBroughtDrafts(store, [card], []);
    const drafts = store.threadDrafts('thread-quotes');
    expect(drafts).toHaveLength(2);
    expect(drafts.map((d) => d.contact).sort()).toEqual(['Ben Park', 'Nora Stein']);
    expect(broughtDraftIdsForCard(card, (tid) => store.threadDrafts(tid)).sort()).toEqual(drafts.map((d) => d.id).sort());
    store.close();
  });

  it('attaches commsId and draftId without mutating storage, and keeps array identity when unchanged', () => {
    const store = new Store(database());
    const card = makeCard();
    const plain = makeCard({ id: 'card-plain', items: [cardItem('Regular question')], askReading: undefined });
    store.upsertCard(card);
    syncBroughtDrafts(store, [card], [person()]);
    const expectedDraftId = readDraftId('thread-quotes', card.askMessageId, broughtMsg());

    const plainList = [plain];
    expect(attachMessageLinks(plainList, [person()], (tid) => store.threadDrafts(tid))).toBe(plainList);

    const enriched = attachMessageLinks([card, plain], [person()], (tid) => store.threadDrafts(tid));
    expect(enriched[0]!.items[0]!.reading!.brings[0]).toMatchObject({
      commsId: 'chat-1',
      draftId: expectedDraftId,
    });
    expect(enriched[1]).toBe(plain);
    store.close();
  });
});

describe('holdsDraft and judgeDraft for draft_read_ drafts', () => {
  const quoteMessage = [
    'Here is the note to send to Nora:',
    '',
    '> Hi Nora, here are the two test quotes for Friday.',
    '> Let me know which option works best.',
    '',
    'NEEDS YOU',
    'Needs operator: Please send this to Nora.',
  ].join('\n');
  const fullText = 'Hi Nora, here are the two test quotes for Friday.\nLet me know which option works best.';

  it('verifies a draft_read_ draft against a Markdown quote block and refuses if the text changed', () => {
    const readDraft = {
      id: `${READ_DRAFT_PREFIX}0123456789abcdef0123`,
      threadId: 'thread-quotes',
      sourceMessageId: 'msg-quote',
      contact: 'Nora Stein',
      channel: 'WhatsApp',
      fullText,
    };
    expect(holdsDraft({ text: quoteMessage }, readDraft)).toBe(true);
    expect(judgeDraft(readDraft, { words: { text: quoteMessage }, live: true }, [])).toEqual({ verdict: 'send' });

    const editedMessage = quoteMessage.replace('Friday', 'Monday');
    expect(holdsDraft({ text: editedMessage }, readDraft)).toBe(false);
    expect(judgeDraft(readDraft, { words: { text: editedMessage }, live: true }, [])).toEqual({ verdict: 'refuse' });

    // A non-draft_read_ draft still requires a **Draft for ...** block.
    expect(holdsDraft({ text: quoteMessage }, { ...readDraft, id: 'draft_t3_regular' })).toBe(false);

    // Zero-width/bidi characters and fenced code block delimiters stripped by wholeText() still verify cleanly.
    const hiddenCharsMessage = [
      'Here is the note:',
      '```text',
      'Hi Nora,\u200b here are the two\u00ad test quotes for Friday.\ufeff',
      'Let me know which option works best.',
      '```',
    ].join('\n');
    expect(holdsDraft({ text: hiddenCharsMessage }, readDraft)).toBe(true);
    expect(judgeDraft(readDraft, { words: { text: hiddenCharsMessage }, live: true }, [])).toEqual({ verdict: 'send' });
  });
});

describe('card and Comms two-way sync for a plan-read message', () => {
  const QUOTE_BODY = [
    'I prepared the update for Nora:',
    '',
    '> Hi Nora, here are the two test quotes for Friday.',
    '',
    'NEEDS YOU',
    'Needs operator: Please send the two test quotes to Nora.',
    'Default: wait',
  ].join('\n');

  async function setupLinkedDusk(multiItem = false) {
    const studio = await anotherMachine();
    const askMsgId = 'quotes-1';
    studio.hold(...makeThread('quotes', 'Quotes for Nora', ['assistant', QUOTE_BODY]));
    const d = await dusk(studio);
    await d.shows('Quotes for Nora');
    await vi.waitFor(() => expect(d.store.listCards('open').find((c) => c.threadId === '@studio/quotes')).toBeDefined(), {
      timeout: 5000,
    });

    // Add a live Comms chat with Nora Stein so "Open the chat" resolves.
    d.store.upsertCommsItem({
      id: 'chat-nora-wa',
      workspace: 'work',
      groupId: null,
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Nora Stein',
      subject: '',
      preview: 'Waiting for those quotes',
      fullText: 'Waiting for those quotes',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(1),
      updatedAt: at(1),
      lastActivityAt: at(1),
      lastInboundAt: at(1),
    });

    const card = d.store.listCards('open').find((c) => c.threadId === '@studio/quotes')!;
    const msg = broughtMsg({ messageId: askMsgId });
    const baseItem = card.items[0]!;
    const items: NeedsOperatorItem[] = multiItem
      ? [
          { ...baseItem, itemNumber: 1, reading: readAskItem([msg], { number: 1, oneOfSeveral: true }) },
          cardItem('Should we include shipping?', undefined, 2),
        ]
      : [{ ...baseItem, reading: readAskItem([msg]) }];
    const updatedCard: InboxCard = {
      ...card,
      workspace: 'work',
      askReading: READING,
      items,
    };
    d.store.upsertCard(updatedCard);
    // Attach askReading on getCardById as task 5.1 overlays it in rowToCard.
    const origGetCardById = d.store.getCardById.bind(d.store);
    vi.spyOn(d.store, 'getCardById').mockImplementation((cardId: string) => {
      const found = origGetCardById(cardId);
      return found && cardId === updatedCard.id ? { ...found, askReading: READING } : found;
    });
    d.sync.reconcileBroughtDrafts();

    const snap = (await d.call('GET', '/snapshot')).body;
    const snapCard = (snap.cards as InboxCard[]).find((c) => c.id === updatedCard.id)!;
    const draftId = snapCard.items[0]!.reading!.brings[0]!.draftId!;
    return { d, studio, card: snapCard, draftId, msg };
  }

  it('links commsId and draftId in snapshot, approves the shared Comms draft on card "I sent it", and blocks duplicate sends', async () => {
    const { d, studio, card, draftId, msg } = await setupLinkedDusk(false);
    expect(card.items[0]!.reading!.brings[0]).toMatchObject({
      commsId: 'chat-nora-wa',
      draftId,
    });
    expect(draftId.startsWith(READ_DRAFT_PREFIX)).toBe(true);
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

    // Press "I sent it" with changed text on the card.
    const changedText = 'Hi Nora, here are both test quotes before 18:30.';
    const res = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [
        {
          index: 0,
          choice: 'offered',
          offered: 0,
          reading: READING.id,
          overrideText: changedText,
          expectedPriorAnsweredAt: null,
        },
      ],
      clientRequestId: randomUUID(),
      expectedAskMessageId: card.askMessageId,
    });
    expect(res).toMatchObject({ status: 200 });
    expect(res.body.dispatchedMessage).toBe(sentWords(msg.to, changedText, true));
    expect(studio.state.answers).toHaveLength(1);
    expect(d.store.getCardById(card.id)?.status).toBe('done');
    expect(d.store.getCommsById(draftId)?.state).toBe('approved');

    // Confirming the same draft in Comms afterwards is refused without sending to T3 again.
    const dupComms = await d.call('POST', `/comms/${encodeURIComponent(draftId)}/confirm`, {
      action: 'approved_sent',
    });
    expect(dupComms.status).toBe(409);
    expect(studio.state.answers).toHaveLength(1);
  });

  it('settles card "I sent it" locally without resending to T3 if the shared Comms draft is already approved, and refuses contradictory override text', async () => {
    const { d, studio, card, draftId } = await setupLinkedDusk(true);
    // Simulate draft already confirmed in Comms while the card item still shows open (e.g. after a re-read).
    d.store.updateCommsState(draftId, 'approved');

    // Contradictory overrideText is refused without dispatching.
    const changedRes = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [
        {
          index: 0,
          choice: 'offered',
          offered: 0,
          reading: READING.id,
          overrideText: 'Completely different words that were not confirmed.',
          expectedPriorAnsweredAt: null,
        },
      ],
      clientRequestId: randomUUID(),
      expectedAskMessageId: card.askMessageId,
    });
    expect(changedRes).toMatchObject({ status: 409, body: { dispatchFailedBeforeDelivery: true } });
    expect(studio.state.answers).toHaveLength(0);

    // Pressing "I sent it" with the confirmed text settles the item locally with 200 and sends nothing to T3.
    const reqId = randomUUID();
    const settleRes = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [
        {
          index: 0,
          choice: 'offered',
          offered: 0,
          reading: READING.id,
          expectedPriorAnsweredAt: null,
        },
      ],
      clientRequestId: reqId,
      expectedAskMessageId: card.askMessageId,
    });
    expect(settleRes).toMatchObject({ status: 200, body: { ok: true, messageId: null } });
    expect(studio.state.answers).toHaveLength(0);
    const afterSettle = d.store.getCardById(card.id)!;
    expect(afterSettle.status).toBe('open');
    expect((afterSettle.metadata.answeredDecisions as { items: Record<string, { choice: string }> }).items['0']?.choice).toBe(
      'offered'
    );

    // Retrying the exact same clientRequestId on a single-item card that closed via already-approved settle returns 200.
    const single = await setupLinkedDusk(false);
    single.d.store.updateCommsState(single.draftId, 'approved');
    const singleReqId = randomUUID();
    const firstTry = await single.d.call('POST', `/cards/${encodeURIComponent(single.card.id)}/decide`, {
      decisions: [{ index: 0, choice: 'offered', offered: 0, reading: READING.id, expectedPriorAnsweredAt: null }],
      clientRequestId: singleReqId,
      expectedAskMessageId: single.card.askMessageId,
    });
    expect(firstTry).toMatchObject({ status: 200, body: { ok: true, allResolved: true, messageId: null } });
    expect(single.d.store.getCardById(single.card.id)?.status).toBe('done');
    const retryAfterDrop = await single.d.call('POST', `/cards/${encodeURIComponent(single.card.id)}/decide`, {
      decisions: [{ index: 0, choice: 'offered', offered: 0, reading: READING.id, expectedPriorAnsweredAt: null }],
      clientRequestId: singleReqId,
      expectedAskMessageId: single.card.askMessageId,
    });
    expect(retryAfterDrop).toMatchObject({ status: 200, body: { ok: true } });
    expect(single.studio.state.answers).toHaveLength(0);

    // When a note accompanies an already-approved item, only the note goes to T3 (composed via validateAndComposeDecisions).
    const withNote = await setupLinkedDusk(false);
    withNote.d.store.updateCommsState(withNote.draftId, 'approved');
    const noteRes = await withNote.d.call('POST', `/cards/${encodeURIComponent(withNote.card.id)}/decide`, {
      decisions: [{ index: 0, choice: 'offered', offered: 0, reading: READING.id, expectedPriorAnsweredAt: null }],
      note: 'Also please check the footer.',
      clientRequestId: randomUUID(),
      expectedAskMessageId: withNote.card.askMessageId,
    });
    expect(noteRes).toMatchObject({ status: 200, body: { dispatchedMessage: 'Also please check the footer.' } });
    expect(withNote.studio.state.answers).toHaveLength(1);
  });

  it('waits until all brought messages on a single item are confirmed in Comms before settling that item', async () => {
    const studio = await anotherMachine();
    const danaText = 'Hi Dana, the quotes are ready.';
    const omarText = 'Hi Omar, the quotes are ready.';
    const body = [
      'Two notes to send:',
      '',
      `> ${danaText}`,
      '',
      `> ${omarText}`,
      '',
      'NEEDS YOU',
      'Needs operator: Send both notes.',
      'Default: wait',
    ].join('\n');
    studio.hold(...makeThread('two-msgs', 'Two messages', ['assistant', body]));
    const d = await dusk(studio);
    await d.shows('Two messages');
    await vi.waitFor(() => expect(d.store.listCards('open').find((c) => c.threadId === '@studio/two-msgs')).toBeDefined(), {
      timeout: 5000,
    });

    const card = d.store.listCards('open').find((c) => c.threadId === '@studio/two-msgs')!;
    const msgDana = broughtMsg({ to: 'Dana Reyes', text: danaText, messageId: 'two-msgs-1' });
    const msgOmar = broughtMsg({ to: 'Omar Lindt', text: omarText, messageId: 'two-msgs-1' });
    d.store.upsertCard({
      ...card,
      workspace: 'work',
      items: [{ ...card.items[0]!, reading: readAskItem([msgDana, msgOmar]) }],
    });
    d.sync.reconcileBroughtDrafts();

    const danaDraftId = readDraftId(card.threadId!, card.askMessageId, msgDana);
    const omarDraftId = readDraftId(card.threadId!, card.askMessageId, msgOmar);
    expect(d.store.getCommsById(danaDraftId)?.state).toBe('pending_review');
    expect(d.store.getCommsById(omarDraftId)?.state).toBe('pending_review');

    // Confirming Dana's draft alone must NOT settle the item, close the card, or retire Omar's draft.
    expect((await d.call('POST', `/comms/${encodeURIComponent(danaDraftId)}/confirm`, { action: 'approved_sent' })).status).toBe(200);
    expect(d.store.getCardById(card.id)?.status).toBe('open');
    d.sync.reconcileBroughtDrafts();
    expect(d.store.getCommsById(omarDraftId)?.state).toBe('pending_review');

    // Confirming Omar's draft settles the item and closes the card.
    expect((await d.call('POST', `/comms/${encodeURIComponent(omarDraftId)}/confirm`, { action: 'approved_sent' })).status).toBe(200);
    expect(d.store.getCardById(card.id)?.status).toBe('done');
  });

  it('verifies a draft_read_ draft whose source is an earlier plain progress message over T3 live connection', async () => {
    const studio = await anotherMachine();
    const quoteText = 'Hi Nora, here are the two test quotes for Friday.';
    const progressMsg = `I drafted this earlier:\n\n> ${quoteText}`;
    const laterAsk = 'Nora still has not received the quotes.\n\nNEEDS YOU\nNeeds operator: Send the quotes to Nora.\nDefault: wait';
    studio.hold(...makeThread('earlier-quote', 'Earlier quote', ['assistant', progressMsg], ['assistant', laterAsk]));
    const d = await dusk(studio);
    await d.shows('Earlier quote');
    await vi.waitFor(
      () => expect(d.store.listCards('open').find((c) => c.threadId === '@studio/earlier-quote')).toBeDefined(),
      { timeout: 5000 }
    );

    const card = d.store.listCards('open').find((c) => c.threadId === '@studio/earlier-quote')!;
    const msg = broughtMsg({ messageId: 'earlier-quote-1', text: quoteText });
    d.store.upsertCard({
      ...card,
      workspace: 'work',
      items: [{ ...card.items[0]!, reading: readAskItem([msg]) }],
    });
    d.sync.reconcileBroughtDrafts();

    const draftId = readDraftId(card.threadId!, card.askMessageId, msg);
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

    // ThreadRead.check must read the live progress message text and return clear / allow confirm.
    const check = await d.call('GET', `/comms/${encodeURIComponent(draftId)}/later-activity`);
    expect(check.status).toBe(200);
    expect(check.body).toEqual({ state: 'clear', laterActivity: null });
    const confirm = await d.call('POST', `/comms/${encodeURIComponent(draftId)}/confirm`, { action: 'approved_sent' });
    expect(confirm.status).toBe(200);
    expect(d.store.getCardById(card.id)?.status).toBe('done');
  });

  it('confirms a draft_read_ draft from Comms against a quote block, settles the item on a multi-item card, and closes a single-item card', async () => {
    // Multi-item card: confirming in Comms settles item 0 and keeps the card open for item 1.
    const multi = await setupLinkedDusk(true);
    const check = await multi.d.call('GET', `/comms/${encodeURIComponent(multi.draftId)}/later-activity`);
    expect(check.status).toBe(200);
    expect(check.body).toEqual({ state: 'clear', laterActivity: null });

    const confirmMulti = await multi.d.call('POST', `/comms/${encodeURIComponent(multi.draftId)}/confirm`, {
      action: 'approved_sent',
    });
    expect(confirmMulti.status).toBe(200);
    expect(multi.studio.state.answers).toHaveLength(1);
    const updatedMulti = multi.d.store.getCardById(multi.card.id)!;
    expect(updatedMulti.status).toBe('open');
    const answered = (updatedMulti.metadata.answeredDecisions as { items: Record<string, { choice: string; text: string }> }).items;
    expect(answered['0']).toMatchObject({ choice: 'offered', text: sentWords(multi.msg.to, multi.msg.text) });
    expect(answered['1']).toBeUndefined();

    // Single-item card: confirming in Comms closes the card as done.
    const single = await setupLinkedDusk(false);
    const confirmSingle = await single.d.call('POST', `/comms/${encodeURIComponent(single.draftId)}/confirm`, {
      action: 'approved_sent',
    });
    expect(confirmSingle.status).toBe(200);
    expect(single.d.store.getCardById(single.card.id)?.status).toBe('done');
  });

  it('archives a single-item card when its draft_read_ draft is archived in Comms, leaves multi-item cards open, and moves drafts on manual close/reopen', async () => {
    const multi = await setupLinkedDusk(true);
    const archMulti = await multi.d.call('POST', `/comms/${encodeURIComponent(multi.draftId)}/confirm`, {
      action: 'archive',
    });
    expect(archMulti.status).toBe(200);
    expect(multi.d.store.getCommsById(multi.draftId)?.state).toBe('archived');
    expect(multi.d.store.getCardById(multi.card.id)?.status).toBe('open');

    const single = await setupLinkedDusk(false);
    // Manual card close archives pending draft_read_; manual reopen restores it to pending_review.
    const closeCard = await single.d.call('POST', `/cards/${encodeURIComponent(single.card.id)}/status`, {
      status: 'done',
    });
    expect(closeCard.status).toBe(200);
    expect(single.d.store.getCommsById(single.draftId)?.state).toBe('archived');

    const reopenCard = await single.d.call('POST', `/cards/${encodeURIComponent(single.card.id)}/status`, {
      status: 'open',
    });
    expect(reopenCard.status).toBe(200);
    expect(single.d.store.getCommsById(single.draftId)?.state).toBe('pending_review');

    // Archiving in Comms closes the single-item card.
    const archSingle = await single.d.call('POST', `/comms/${encodeURIComponent(single.draftId)}/confirm`, {
      action: 'archive',
    });
    expect(archSingle.status).toBe(200);
    expect(single.d.store.getCardById(single.card.id)?.status).toBe('done');
    expect(single.d.store.getCardById(single.card.id)?.resolutionNote).toBe('draft_archived_in_comms');
  });

  it('verifies a draft_read_ draft through the local history reader too', async () => {
    const history = ownHistory();
    history.hold(...makeThread('local-quotes', 'Local quotes', ['assistant', QUOTE_BODY]));
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow();

    const card = d.store.listCards('open').find((c) => c.threadId === 'local-quotes')!;
    const msg = broughtMsg({ messageId: 'local-quotes-1' });
    d.store.upsertCard({
      ...card,
      askReading: READING,
      items: [cardItem('Send the two test quotes to Nora.', readAskItem([msg]))],
    });
    d.sync.reconcileBroughtDrafts();

    const draftId = readDraftId('local-quotes', card.askMessageId, msg);
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

    const check = await d.call('GET', `/comms/${encodeURIComponent(draftId)}/later-activity`);
    expect(check.status).toBe(200);
    expect(check.body).toEqual({ state: 'clear', laterActivity: null });
  });

  it('gives a later ask bringing the same earlier quote its own pending draft and lets "I sent it" succeed', async () => {
    const { d, studio, card, draftId, msg } = await setupLinkedDusk(false);
    // First ask confirmed -> draftId approved.
    d.store.updateCommsState(draftId, 'approved');

    // A later ask on the same thread brings the same earlier quote message.
    const laterCard = makeCard({
      id: 'card-later-ask',
      fingerprint: 'fp-later-ask',
      threadId: card.threadId,
      threadLink: card.threadLink,
      askMessageId: 'quotes-2',
      askCreatedAt: at(25),
      items: [cardItem('Nora still needs the quotes.', readAskItem([msg]))],
      metadata: card.metadata,
    });
    d.store.upsertCard(laterCard);
    const origGet = d.store.getCardById.bind(d.store);
    vi.spyOn(d.store, 'getCardById').mockImplementation((cardId: string) => {
      const found = origGet(cardId);
      return found && cardId === laterCard.id ? { ...found, askReading: READING } : found;
    });
    d.sync.reconcileBroughtDrafts();

    const secondDraftId = readDraftId(laterCard.threadId!, 'quotes-2', msg);
    expect(secondDraftId).not.toBe(draftId);
    expect(d.store.getCommsById(secondDraftId)?.state).toBe('pending_review');

    const res = await d.call('POST', `/cards/${encodeURIComponent(laterCard.id)}/decide`, {
      decisions: [{ index: 0, choice: 'offered', offered: 0, reading: READING.id, expectedPriorAnsweredAt: null }],
      clientRequestId: randomUUID(),
      expectedAskMessageId: 'quotes-2',
    });
    expect(res).toMatchObject({ status: 200 });
    expect(studio.state.answers).toHaveLength(1);
    expect(d.store.getCommsById(secondDraftId)?.state).toBe('approved');
  });

  it('closes a paired outbound_draft card when a decision card confirms their shared DRAFT_BLOCK draft, and keeps it open when the decision card closes by hand', async () => {
    const studio = await anotherMachine();
    const draftText = 'Hi Nora, here are the two test quotes for Friday.';
    const m1Body = `Here is the note:\n\n**Draft for Nora Stein, WhatsApp**\n\n${draftText}\n\nNEEDS YOU\nNeeds operator: Send the draft to Nora.\nDefault: wait`;
    studio.hold(...makeThread('shared-draft', 'Shared draft', ['assistant', m1Body]));
    const d = await dusk(studio);
    await d.shows('Shared draft');
    await vi.waitFor(
      () => {
        expect(d.store.threadDrafts('@studio/shared-draft').find((one) => one.state === 'pending_review')).toBeDefined();
        expect(d.store.listCards('open').find((c) => c.threadId === '@studio/shared-draft')).toBeDefined();
      },
      { timeout: 5000 }
    );

    const blockDraft = d.store.threadDrafts('@studio/shared-draft').find((one) => one.state === 'pending_review')!;
    const pairedDraftCard = d.store.listCards('open').find((c) => c.threadId === '@studio/shared-draft')!;
    expect(pairedDraftCard.kind).toBe('outbound_draft');

    // A later decision card in the same thread brings the m1 draft's message.
    const msg = broughtMsg({ messageId: blockDraft.sourceMessageId!, text: draftText });
    const decisionCard = makeCard({
      id: 'card-decision-brings-m1',
      fingerprint: 'fp-decision-brings-m1',
      kind: 'decision',
      workspace: pairedDraftCard.workspace,
      threadId: pairedDraftCard.threadId,
      threadLink: pairedDraftCard.threadLink,
      askMessageId: 'shared-draft-2',
      askCreatedAt: at(20),
      items: [cardItem('Nora still needs the quotes.', readAskItem([msg]))],
      metadata: pairedDraftCard.metadata,
    });
    d.store.upsertCard(decisionCard);
    const origGet = d.store.getCardById.bind(d.store);
    vi.spyOn(d.store, 'getCardById').mockImplementation((cardId: string) => {
      const found = origGet(cardId);
      return found && cardId === decisionCard.id ? { ...found, askReading: READING } : found;
    });
    d.sync.reconcileBroughtDrafts();
    // Should reuse blockDraft instead of creating a duplicate draft_read_ row.
    expect(d.store.threadDrafts('@studio/shared-draft')).toHaveLength(1);

    // Manually closing the decision card must NOT archive the shared DRAFT_BLOCK draft while pairedDraftCard is open.
    const closeDecision = await d.call('POST', `/cards/${encodeURIComponent(decisionCard.id)}/status`, { status: 'done' });
    expect(closeDecision.status).toBe(200);
    expect(d.store.getCommsById(blockDraft.id)?.state).toBe('pending_review');
    expect(d.store.getCardById(pairedDraftCard.id)?.status).toBe('open');

    // Reopen the decision card, then press "I sent it" -> approves blockDraft AND closes pairedDraftCard too.
    expect((await d.call('POST', `/cards/${encodeURIComponent(decisionCard.id)}/status`, { status: 'open' })).status).toBe(200);
    const decide = await d.call('POST', `/cards/${encodeURIComponent(decisionCard.id)}/decide`, {
      decisions: [{ index: 0, choice: 'offered', offered: 0, reading: READING.id, expectedPriorAnsweredAt: null }],
      clientRequestId: randomUUID(),
      expectedAskMessageId: decisionCard.askMessageId,
    });
    expect(decide).toMatchObject({ status: 200 });
    expect(studio.state.answers).toHaveLength(1);
    expect(d.store.getCommsById(blockDraft.id)?.state).toBe('approved');
    expect(d.store.getCardById(pairedDraftCard.id)?.status).toBe('done');
  });

  it('checks all Comms people past the 500-person snapshot cap for ambiguity and isolates reconcileBroughtDrafts errors', async () => {
    const { d, card } = await setupLinkedDusk(false);
    // Seed 505 settled conversations plus an older settled "Nora Ali" past the 500-person snapshot cap.
    d.store.transaction(() => {
      for (let i = 0; i < 505; i += 1) {
        const ts = new Date(Date.parse(at(0)) - (i + 10) * 60_000).toISOString();
        d.store.upsertCommsItem({
          id: `chat-filler-${i}`,
          workspace: 'work',
          groupId: null,
          channel: 'WhatsApp',
          direction: 'inbound',
          state: 'waiting',
          contact: `Person ${i} Example`,
          subject: '',
          preview: 'Ok',
          fullText: 'Ok',
          sourceFile: null,
          threadId: null,
          threadLink: null,
          createdAt: ts,
          updatedAt: ts,
          lastActivityAt: ts,
          lastInboundAt: ts,
        });
      }
      const oldTs = new Date(Date.parse(at(0)) - 10_000 * 60_000).toISOString();
      d.store.upsertCommsItem({
        id: 'chat-nora-ali-old',
        workspace: 'work',
        groupId: null,
        channel: 'WhatsApp',
        direction: 'inbound',
        state: 'waiting',
        contact: 'Nora Ali',
        subject: '',
        preview: 'Thanks!',
        fullText: 'Thanks!',
        sourceFile: null,
        threadId: null,
        threadLink: null,
        createdAt: oldTs,
        updatedAt: oldTs,
        lastActivityAt: oldTs,
        lastInboundAt: oldTs,
      });
    });

    // Update the card's brought message to ambiguous first name "Nora" with no channel hint.
    const ambiguousMsg = broughtMsg({ to: 'Nora', via: null, messageId: 'quotes-1' });
    const storedCard = d.store.getCardById(card.id)!;
    d.store.upsertCard({
      ...storedCard,
      items: [{ ...storedCard.items[0]!, reading: readAskItem([ambiguousMsg]) }],
    });

    const snap = (await d.call('GET', '/snapshot')).body;
    // Snapshot people list is capped so Nora Ali is omitted from snapshot.people, yet commsId must still stay null.
    expect((snap.people as CommsPerson[]).some((p) => p.name === 'Nora Ali')).toBe(false);
    const snapCard = (snap.cards as InboxCard[]).find((c) => c.id === card.id)!;
    expect(snapCard.items[0]!.reading!.brings[0]!.commsId).toBeNull();

    // Finding 7: reconcileBroughtDrafts never throws if SQLite is briefly unavailable.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(d.store, 'listCards').mockImplementationOnce(() => {
      throw new Error('database is locked');
    });
    expect(() => d.sync.reconcileBroughtDrafts()).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });

  it('keeps snoozed operator-archived read drafts across 30-day pruning, ignores unrelated legacy drafts, and keeps away machine drafts out of Comms', async () => {
    const { d, card, draftId, msg } = await setupLinkedDusk(false);

    // Archiving an unrelated legacy draft (sourceMessageId: null) in the same thread must NOT close the card.
    const legacyDraft = makeDraft({
      id: 'draft_legacy_old',
      threadId: card.threadId,
      threadLink: card.threadLink,
      sourceMessageId: null,
      contact: 'Nora Stein',
      fullText: msg.text,
    });
    d.store.upsertCommsItem(legacyDraft);
    const archLegacy = await d.call('POST', `/comms/${encodeURIComponent(legacyDraft.id)}/confirm`, { action: 'archive' });
    expect(archLegacy.status).toBe(200);
    expect(d.store.getCardById(card.id)?.status).toBe('open');

    // Moving a paired machine's draft to away_drafts keeps it out of comms_items across reconcileBroughtDrafts.
    expect(d.store.takeDraftsAway('studio')).toBeGreaterThan(0);
    expect(d.store.getCommsById(draftId)).toBeNull();
    d.sync.reconcileBroughtDrafts();
    expect(d.store.getCommsById(draftId)).toBeNull();
    expect(d.store.bringDraftsBack('studio')).toBeGreaterThan(0);
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

    // An operator-archived draft_read_ on a card snoozed for >30 days is NOT pruned or revived by sync.
    d.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: new Date(Date.now() + 45 * 86_400_000).toISOString() });
    d.store.updateCommsState(draftId, 'archived');
    d.store.markReadDraftArchivedByOperator(draftId, new Date(Date.now() - 45 * 86_400_000).toISOString());
    d.store.pruneOldResolvedCards(30);
    expect(d.store.isReadDraftArchivedByOperator(draftId)).toBe(true);
    d.sync.reconcileBroughtDrafts();
    expect(d.store.getCommsById(draftId)?.state).toBe('archived');
  });
});
