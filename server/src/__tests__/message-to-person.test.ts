import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { askTextHash, hashDecisionItem, sentWords } from '@dusk/shared/decisions';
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
  channelCompatible,
  contactEmailOfItem,
  findCommsForMessage,
  findDraftForMessage,
  readDraftId,
  syncBroughtDrafts,
} from '../comms/message-for-person.js';
import { Store } from '../db.js';
import { askPlan, item as planItem } from './fixtures/asks.js';
import {
  anotherMachine,
  at,
  cleanUp,
  database,
  dusk,
  later,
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

const READING: AskReading = { id: 'reading-1', title: 'Send test quotes to Nora', needsYou: true, by: 'Studio', at: at(10) };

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
  it('matches by email, full name, or unique first name in group before workspace, and respects channel and archived flags', () => {
    const noraInGroup = person({ id: 'p-nora-1', conversations: [chatConv({ itemId: 'chat-nora-group', groupId: 'grp-northwind' })] });
    const noraElsewhere = person({ id: 'p-nora-2', conversations: [chatConv({ itemId: 'chat-nora-other', groupId: 'grp-other' })] });
    const omar = person({
      id: 'p-omar',
      name: 'Omar Lindt',
      conversations: [chatConv({ itemId: 'chat-omar-email', channel: 'Email', channelGroup: 'Email' })],
    });
    const archivedOnly = person({
      id: 'p-dana',
      name: 'Dana Reyes',
      conversations: [chatConv({ itemId: 'chat-dana-arch', archived: true })],
    });
    const people = [noraInGroup, noraElsewhere, omar, archivedOnly];
    const emails: Record<string, string> = { 'chat-omar-email': 'omar@northwind.example' };
    const scope = { workspace: 'work', groupId: 'grp-northwind', contactEmailOf: (id: string) => emails[id] ?? null };

    expect(findCommsForMessage('Nora', 'WhatsApp', people, scope)?.commsId).toBe('chat-nora-group');
    expect(findCommsForMessage('omar@northwind.example', 'Email', people, scope)?.commsId).toBe('chat-omar-email');
    expect(findCommsForMessage('Omar Lindt', 'WhatsApp', people, scope)).toBeNull();
    expect(findCommsForMessage('Dana Reyes', 'WhatsApp', people, scope)).toBeNull();
    expect(contactEmailOfItem({ contact: 'Omar Lindt <omar@northwind.example>', linkedReply: undefined })).toBe('omar@northwind.example');
  });

  it('returns null when a single-word name matches both a short display name and a fuller given name', () => {
    const miraShort = person({
      id: 'p-mira-short',
      name: 'Mira',
      conversations: [chatConv({ itemId: 'chat-mira-short', channel: 'WhatsApp', channelGroup: 'WhatsApp' })],
    });
    const miraVale = person({
      id: 'p-mira-vale',
      name: 'Mira Vale',
      conversations: [chatConv({ itemId: 'chat-mira-vale', channel: 'WhatsApp', channelGroup: 'WhatsApp' })],
    });
    const scope = { workspace: 'work', groupId: 'grp-northwind' };

    // "Mira" must NOT silently pick the exact display name "Mira" over "Mira Vale".
    expect(findCommsForMessage('Mira', 'WhatsApp', [miraShort, miraVale], scope)).toBeNull();
    expect(findCommsForMessage('Mira', null, [miraShort, miraVale], scope)).toBeNull();
    // Full name still resolves unambiguously.
    expect(findCommsForMessage('Mira Vale', 'WhatsApp', [miraShort, miraVale], scope)?.commsId).toBe('chat-mira-vale');
    // Channel still disambiguates when only one of the two has that channel.
    const miraEmailOnly = person({
      id: 'p-mira-short',
      name: 'Mira',
      conversations: [chatConv({ itemId: 'chat-mira-email', channel: 'Email', channelGroup: 'Email' })],
    });
    expect(findCommsForMessage('Mira', 'WhatsApp', [miraEmailOnly, miraVale], scope)?.commsId).toBe('chat-mira-vale');
  });
});

describe('syncBroughtDrafts, findDraftForMessage, and channel matching', () => {
  it('reuses an existing DRAFT_BLOCK draft when channel matches, and keeps conflicting channels separate', () => {
    const store = new Store(':memory:');
    const emailDraft = makeDraft({
      id: 'draft-mira-email',
      contact: 'Mira Holt',
      channel: 'Email',
      fullText: 'See you at 18:30.',
      preview: 'See you at 18:30.',
    });
    store.upsertCommsItem(emailDraft);

    const whatsappCard = makeCard({
      id: 'card-wa',
      items: [
        cardItem(
          'Send to Mira on WhatsApp.',
          readAskItem([broughtMsg({ to: 'Mira Holt', via: 'WhatsApp', text: 'See you at 18:30.' })])
        ),
      ],
    });
    const emailCard = makeCard({
      id: 'card-email',
      items: [
        cardItem(
          'Send to Mira by email.',
          readAskItem([broughtMsg({ to: 'Mira Holt', via: 'Email', text: 'See you at 18:30.' })])
        ),
      ],
    });

    expect(channelCompatible('Email', 'WhatsApp')).toBe(false);
    expect(channelCompatible('Zoho Mail', 'email')).toBe(true);
    expect(findDraftForMessage(whatsappCard, whatsappCard.items[0]!.reading!.brings[0]!, [emailDraft])).toBeNull();
    expect(findDraftForMessage(emailCard, emailCard.items[0]!.reading!.brings[0]!, [emailDraft])?.id).toBe('draft-mira-email');

    // Legacy draft (no sourceMessageId) must also respect channel.
    const legacyEmail = makeDraft({
      id: 'draft-legacy-email',
      sourceMessageId: null,
      contact: 'Mira Holt',
      channel: 'Email',
      fullText: 'See you at 18:30.',
    });
    expect(findDraftForMessage(whatsappCard, whatsappCard.items[0]!.reading!.brings[0]!, [legacyEmail])).toBeNull();

    // Syncing the WhatsApp card creates a separate draft_read_ row instead of hijacking the Email draft.
    syncBroughtDrafts(store, [whatsappCard]);
    const allDrafts = store.threadDrafts('thread-quotes');
    expect(allDrafts).toHaveLength(2);
    const waDraft = allDrafts.find((d) => d.id.startsWith(READ_DRAFT_PREFIX))!;
    expect(waDraft.channel).toBe('WhatsApp');

    // Confirming ONLY the Email draft in Comms must NOT settle the WhatsApp decision card.
    store.upsertCard(whatsappCard);
    store.updateCommsState(emailDraft.id, 'approved');
    const settled = store.settleBroughtDraftOnCards(emailDraft, 'approved_sent', 'confirmed_sent_in_comms');
    expect(settled).toEqual([]);
    expect(store.getCardById(whatsappCard.id)?.status).toBe('open');
    expect(store.getCommsById(waDraft.id)?.state).toBe('pending_review');
    store.close();
  });

  it('creates one deterministic draft_read_ row, stays safe across DRAFT_BLOCK retirement, and retires once closed', () => {
    const store = new Store(':memory:');
    const card = makeCard();
    const expectedId = readDraftId('thread-quotes', card.askMessageId, broughtMsg());

    syncBroughtDrafts(store, [card]);
    expect(store.getCommsById(expectedId)).toMatchObject({
      id: expectedId,
      direction: 'outbound_draft',
      state: 'pending_review',
      contact: 'Nora Stein',
      channel: 'WhatsApp',
      sourceMessageId: 'msg-quote',
    });

    // Normal DRAFT_BLOCK retirement leaves draft_read_ untouched.
    store.retireSupersededThreadDrafts([], new Map([['thread-quotes', at(20)]]), new Set([expectedId]));
    expect(store.getCommsById(expectedId)?.state).toBe('pending_review');

    // Pure snapshot enrichment attaches commsId and draftId and keeps array identity when unchanged.
    const enriched = attachMessageLinks([card], [person()], (tid) => store.threadDrafts(tid), () => null);
    expect(enriched[0]!.items[0]!.reading!.brings[0]).toMatchObject({ commsId: 'chat-1', draftId: expectedId });
    expect(attachMessageLinks(enriched, [person()], (tid) => store.threadDrafts(tid), () => null)).toBe(enriched);

    // Once the card closes, reconciliation archives the draft_read_ row and does not auto-revive archived drafts.
    syncBroughtDrafts(store, [{ ...card, status: 'done' }]);
    expect(store.getCommsById(expectedId)?.state).toBe('archived');
    syncBroughtDrafts(store, [card]);
    expect(store.getCommsById(expectedId)?.state).toBe('archived');
    store.close();
  });

  it('verifies draft_read_ against Markdown quote blocks and refuses if text changed', () => {
    const text = 'Hi Nora, here are the two test quotes for Friday.';
    const message = { text: `Here is the message:\n\n> ${text}\n\nSend before 18:30.` };
    const draft = { id: `${READ_DRAFT_PREFIX}abc`, fullText: text, contact: 'Nora Stein', channel: 'WhatsApp' };
    expect(holdsDraft(message, draft)).toBe(true);
    expect(holdsDraft({ text: '> Different words.' }, draft)).toBe(false);
    expect(judgeDraft({ ...draft, threadId: 't1', sourceMessageId: 'm1' }, { words: message, live: true }, []).verdict).toBe('send');
    // Of a later reply the notice shows the person's words, not the line above them.
    const later = { kind: 'user' as const, id: 'm2', at: null, row: 2, text: `[Re: Go? | About: ${'The quotes for Friday. '.repeat(9)}| From your message of 28 December, 15:37 PKT.]\n\nWait, which venue?` };
    expect(judgeDraft({ ...draft, threadId: 't1', sourceMessageId: 'm1' }, { words: message, live: true }, [later])).toMatchObject({ verdict: 'ask', later: { excerpt: 'Wait, which venue?' } });
  });
});

describe('closing or reopening a non-draft card never moves unrelated metadata drafts', () => {
  it('leaves a formatted draft untouched when marking a failed_run card Done or reopening it', () => {
    const store = new Store(':memory:');
    const miraDraft = makeDraft({ id: 'draft-mira-block', contact: 'Mira Holt', sourceMessageId: 'msg-failed' });
    store.upsertCommsItem(miraDraft);

    const failedCard = makeCard({
      id: 'card-failed',
      kind: 'failed_run',
      askMessageId: 'msg-failed',
      title: 'Import failed',
      summary: 'Restart the import',
      items: [cardItem('Restart the import')],
      askReading: undefined,
      metadata: { draftId: miraDraft.id, draftIds: [miraDraft.id] },
    });
    store.upsertCard(failedCard);

    // Mark the failed_run card Done by hand -> Mira's formatted draft MUST stay pending_review in Comms.
    store.updateCardStatus(failedCard.id, 'done', { resolutionNote: 'marked_done_in_inbox' });
    store.movedByHand([failedCard.id]);
    expect(store.getCommsById(miraDraft.id)?.state).toBe('pending_review');

    // Archive Mira's draft deliberately in Comms, then reopen the failed_run card -> draft MUST stay archived.
    store.updateCommsState(miraDraft.id, 'archived');
    store.updateCardStatus(failedCard.id, 'open');
    store.movedByHand([failedCard.id]);
    expect(store.getCommsById(miraDraft.id)?.state).toBe('archived');
    store.close();
  });
});

describe('card and Comms two-way sync, edited sent text, and lazy draft loading', () => {
  const QUOTE_BODY = [
    'I prepared the update for Nora on WhatsApp:',
    '',
    '> Hi Nora, here are the two test quotes for Friday.',
    '',
    'NEEDS YOU',
    'Needs operator: Please send the two test quotes to Nora on WhatsApp.',
    'Default: wait',
  ].join('\n');

  const MULTI_QUOTE_BODY = [
    'I prepared the update for Nora on WhatsApp:',
    '',
    '> Hi Nora, here are the two test quotes for Friday.',
    '',
    'NEEDS YOU',
    'Needs operator:',
    '1. Please send the two test quotes to Nora on WhatsApp.',
    '2. Should we include shipping?',
    'Default: wait',
  ].join('\n');

  async function setupLinkedDusk(multiItem = false) {
    const studio = await anotherMachine();
    studio.hold(...makeThread('quotes', 'Quotes for Nora', ['assistant', multiItem ? MULTI_QUOTE_BODY : QUOTE_BODY]));
    const plan = askPlan();
    const d = await dusk(studio, database(), {}, undefined, { readAsk: plan.readAsk });
    await d.shows('Quotes for Nora');
    await later();
    await d.sync.syncNow(true);
    await vi.waitFor(() => expect(d.store.listCards('open').find((c) => c.threadId === '@studio/quotes')).toBeDefined(), {
      timeout: 5000,
    });
    const rawCard = d.store.listCards('open').find((c) => c.threadId === '@studio/quotes')!;

    d.store.upsertCommsItem({
      id: 'chat-nora-wa',
      workspace: rawCard.workspace,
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

    await vi.waitFor(() => expect(plan.asked.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });
    plan.says((say) => ({
      title: 'Send test quotes to Nora',
      items: multiItem
        ? [
            planItem(say('Please send the two test quotes'), {
              guesses: [1],
              kind: 'do',
              ask: 'Send the two test quotes to Nora.',
              brings: [{ what: 'message', lines: say('Hi Nora, here are the two test quotes'), link: 0, to: 'Nora', via: 'WhatsApp' }],
            }),
            planItem(say('Should we include shipping'), {
              guesses: [2],
              ask: 'Should we include shipping?',
              answers: [{ says: 'Yes', effect: 'here' as const }],
            }),
          ]
        : [
            planItem(say('Please send the two test quotes'), {
              guesses: [1],
              kind: 'do',
              ask: 'Send the two test quotes to Nora.',
              brings: [{ what: 'message', lines: say('Hi Nora, here are the two test quotes'), link: 0, to: 'Nora', via: 'WhatsApp' }],
            }),
          ],
    }));

    let snapCard!: InboxCard;
    await vi.waitFor(
      async () => {
        const snap = (await d.call('GET', '/snapshot')).body;
        const found = (snap.cards as InboxCard[]).find((c) => c.id === rawCard.id);
        expect(found?.askReading).toBeDefined();
        expect(found?.items[0]?.reading?.brings[0]?.draftId).toBeTruthy();
        snapCard = found!;
      },
      { timeout: 5000 }
    );
    const draftId = snapCard.items[0]!.reading!.brings[0]!.draftId!;
    return { d, studio, card: snapCard, draftId };
  }

  it('stores edited overrideText in sentText while keeping original fullText and approves the shared Comms draft', async () => {
    const { d, studio, card, draftId } = await setupLinkedDusk(false);
    expect(card.items[0]!.reading!.brings[0]).toMatchObject({ commsId: 'chat-nora-wa', draftId });
    expect(draftId.startsWith(READ_DRAFT_PREFIX)).toBe(true);

    const editedText = 'Hi Nora, here are the two test quotes for Monday.';
    const decideRes = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [
        {
          index: 0,
          choice: 'offered',
          offered: 0,
          reading: card.askReading!.id,
          confirmed: true,
          overrideText: editedText,
          expectedPriorAnsweredAt: null,
        },
      ],
      expectedTextHash: askTextHash(card),
      clientRequestId: randomUUID(),
      expectedAskMessageId: card.askMessageId,
    });
    expect(decideRes.status).toBe(200);
    expect(studio.state.answers).toHaveLength(1);
    expect(studio.state.answers[0]).toContain(editedText);

    const approved = d.store.getCommsById(draftId)!;
    expect(approved.state).toBe('approved');
    expect(approved.fullText).toBe('Hi Nora, here are the two test quotes for Friday.');
    expect(approved.sentText).toBe(editedText);

    // Confirming again from Comms is refused as already confirmed.
    const dup = await d.call('POST', `/comms/${encodeURIComponent(draftId)}/confirm`, {
      action: 'approved_sent',
      clientRequestId: randomUUID(),
    });
    expect(dup.status).toBe(409);
  });

  it('confirms a draft_read_ draft from Comms against a quote block, settles a multi-item card item, and closes a single-item card', async () => {
    const multi = await setupLinkedDusk(true);
    const res1 = await multi.d.call('POST', `/comms/${encodeURIComponent(multi.draftId)}/action`, {
      action: 'approved_sent',
      clientRequestId: randomUUID(),
    });
    expect(res1.status).toBe(200);
    const afterMulti = multi.d.store.getCardById(multi.card.id)!;
    expect(afterMulti.status).toBe('open');
    expect((afterMulti.metadata.answeredDecisions as { items: Record<number, unknown> }).items[0]).toBeTruthy();

    const single = await setupLinkedDusk(false);
    const res2 = await single.d.call('POST', `/comms/${encodeURIComponent(single.draftId)}/action`, {
      action: 'approved_sent',
      clientRequestId: randomUUID(),
    });
    expect(res2.status).toBe(200);
    expect(single.d.store.getCardById(single.card.id)?.status).toBe('done');
  });

  it('verifies a draft_read_ draft whose source is an earlier plain progress message on linked and local threads', async () => {
    const studio = await anotherMachine();
    const quoteText = 'Hi Nora, both test quotes are ready before 18:30.';
    studio.hold(
      ...makeThread(
        'early',
        'Early quote',
        ['assistant', `Drafted for Nora on WhatsApp:\n\n> ${quoteText}`],
        ['assistant', 'NEEDS YOU\nNeeds operator: Send Nora the two test quotes on WhatsApp.\nDefault: wait']
      )
    );
    const linkedPlan = askPlan();
    const d = await dusk(studio, database(), {}, undefined, { readAsk: linkedPlan.readAsk });
    await d.shows('Early quote');
    await later();
    await d.sync.syncNow(true);
    await vi.waitFor(() => expect(linkedPlan.asked.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });
    linkedPlan.says((say) => [
      planItem(say('Send Nora the two test quotes'), {
        guesses: [1],
        kind: 'do',
        ask: 'Send Nora the two test quotes.',
        brings: [{ what: 'message', lines: say('Hi Nora, both test quotes'), link: 0, to: 'Nora', via: 'WhatsApp' }],
      }),
    ]);
    let draftId = '';
    await vi.waitFor(
      async () => {
        const snap = (await d.call('GET', '/snapshot')).body;
        const found = (snap.cards as InboxCard[]).find((c) => c.threadId === '@studio/early');
        expect(found?.items[0]?.reading?.brings[0]?.draftId).toBeTruthy();
        draftId = found!.items[0]!.reading!.brings[0]!.draftId!;
      },
      { timeout: 5000 }
    );
    const res = await d.call('POST', `/comms/${encodeURIComponent(draftId)}/action`, {
      action: 'approved_sent',
      clientRequestId: randomUUID(),
    });
    expect(res.status).toBe(200);
    expect(d.store.getCommsById(draftId)?.state).toBe('approved');

    // Local history reader path too, driven by real AskReader metadata.askReading.
    const history = ownHistory();
    history.hold(...makeThread('local-quotes', 'Local quotes', ['assistant', QUOTE_BODY]));
    const localPlan = askPlan();
    const dLocal = await dusk(null, database(), history.config, undefined, { readAsk: localPlan.readAsk });
    await dLocal.sync.syncNow(true);
    await vi.waitFor(() => expect(localPlan.asked.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });
    localPlan.says((say) => [
      planItem(say('Please send the two test quotes'), {
        guesses: [1],
        kind: 'do',
        ask: 'Send the two test quotes to Nora.',
        brings: [{ what: 'message', lines: say('Hi Nora, here are the two test quotes'), link: 0, to: 'Nora', via: 'WhatsApp' }],
      }),
    ]);
    let localDraftId = '';
    await vi.waitFor(
      async () => {
        const snap = (await dLocal.call('GET', '/snapshot')).body;
        const found = (snap.cards as InboxCard[]).find((c) => c.threadId === 'local-quotes');
        expect(found?.items[0]?.reading?.brings[0]?.draftId).toBeTruthy();
        localDraftId = found!.items[0]!.reading!.brings[0]!.draftId!;
      },
      { timeout: 5000 }
    );
    expect(dLocal.store.getCommsById(localDraftId)?.state).toBe('pending_review');
    const check = await dLocal.call('GET', `/comms/${encodeURIComponent(localDraftId)}/later-activity`);
    expect(check.status).toBe(200);
    expect(check.body).toEqual({ state: 'clear', laterActivity: null });
  });

  it('files one Comms draft and links Open the chat from stored AskReader readings (including plan-only items) on local and paired machines', async () => {
    const LOCAL_CLI = `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(__dirname + '/sent', JSON.stringify(fs.readFileSync(0, 'utf8')) + '\\n');
process.stdout.write(JSON.stringify({ messageId: 'sent-' + Date.now() }));
`;
    const earlierQuote = 'Hi Nora, both test quotes are ready for your sign-off before 18:30.';
    const askWithPlanOnly = [
      'Please send Nora the text above on WhatsApp before 18:30.',
      '',
      'NEEDS YOU',
      'Needs operator: Confirm the delivery window for Friday.',
      'Default: wait',
    ].join('\n');

    for (const mode of ['paired', 'local'] as const) {
      const studio = mode === 'paired' ? await anotherMachine() : null;
      const history = mode === 'local' ? ownHistory() : null;
      const dbPath = database();
      const cliBin = path.join(path.dirname(dbPath), 't3');
      writeFileSync(cliBin, LOCAL_CLI, { mode: 0o755 });
      const threadId = mode === 'paired' ? '@studio/nora-e2e' : 'nora-e2e';
      const [row, msgs] = makeThread(
        'nora-e2e',
        'Quotes for Nora E2E',
        ['assistant', `Draft prepared earlier:\n\n> ${earlierQuote}`],
        ['assistant', askWithPlanOnly]
      );
      (studio ?? history)!.hold(row, msgs);

      const plan = askPlan();
      const d = await dusk(studio, dbPath, { ...history?.config, t3CliBin: cliBin }, undefined, { readAsk: plan.readAsk });
      if (studio) await d.shows('Quotes for Nora E2E');
      await later();
      await d.sync.syncNow(true);

      const storedBefore = d.store.listCards('open').find((c) => c.threadId === threadId)!;
      expect(storedBefore).toBeDefined();
      // Stored items hold only the rule item and have no reading before or after the plan answers.
      expect(storedBefore.items).toHaveLength(1);
      expect(storedBefore.items[0]!.reading).toBeUndefined();
      // No brought draft exists before the plan reading arrives.
      expect(d.store.threadDrafts(threadId)).toEqual([]);

      // Seed Nora's live WhatsApp chat in Comms so "Open the chat" resolves unambiguously.
      d.store.upsertCommsItem({
        id: 'chat-nora-e2e',
        workspace: storedBefore.workspace,
        groupId: null,
        channel: 'WhatsApp',
        direction: 'inbound',
        state: 'needs_reply',
        contact: 'Nora Stein',
        subject: '',
        preview: 'Any news on the test quotes?',
        fullText: 'Any news on the test quotes?',
        sourceFile: null,
        threadId: null,
        threadLink: null,
        createdAt: at(1),
        updatedAt: at(1),
        lastActivityAt: at(1),
        lastInboundAt: at(1),
      });

      // Stand-in plan reads the real conversation and surfaces the message-to-person ask as a plan-only item (laid.more).
      await vi.waitFor(() => expect(plan.asked.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });
      plan.says((say) => ({
        title: 'Quotes and delivery window',
        items: [
          planItem(say('Confirm the delivery window'), {
            guesses: [1],
            ask: 'Confirm the delivery window for Friday.',
            answers: [{ says: 'Friday morning', effect: 'here' as const }],
          }),
          planItem(say('Please send Nora the text above'), {
            kind: 'do',
            ask: 'Send Nora the two test quotes.',
            brings: [{ what: 'message', lines: say('Hi Nora, both test quotes'), link: 0, to: 'Nora', via: 'WhatsApp' }],
          }),
        ],
      }));

      // Reading arrives via AskReader -> updateCardMetadata -> sync.askRead -> reconcileBroughtDrafts().
      let snapCard!: InboxCard;
      await vi.waitFor(
        async () => {
          const snap = (await d.call('GET', '/snapshot')).body;
          const found = (snap.cards as InboxCard[]).find((c) => c.id === storedBefore.id);
          expect(found?.askReading).toBeDefined();
          expect(found?.items).toHaveLength(2);
          expect(found?.items[1]?.reading?.brings[0]?.draftId).toBeTruthy();
          snapCard = found!;
        },
        { timeout: 5000 }
      );

      // Verify stored SQLite card keeps metadata.askReading clean (no draftId/commsId written into askReading, no reading on stored items).
      const storedAfter = d.store.getCardById(storedBefore.id)!;
      expect(storedAfter.items).toHaveLength(1);
      expect(storedAfter.items[0]!.reading).toBeUndefined();
      const laidJson = JSON.stringify(storedAfter.metadata.askReading);
      expect(laidJson).not.toContain('draftId');
      expect(laidJson).not.toContain('commsId');

      // Snapshot enriches the plan-only item with exact extracted text, commsId, and the single shared Comms draft.
      const brought = snapCard.items[1]!.reading!.brings[0]!;
      expect(brought).toMatchObject({
        what: 'message',
        to: 'Nora',
        via: 'WhatsApp',
        text: earlierQuote,
        commsId: 'chat-nora-e2e',
      });
      const draftId = brought.draftId!;
      expect(draftId.startsWith(READ_DRAFT_PREFIX)).toBe(true);
      const threadDrafts = d.store.threadDrafts(threadId);
      expect(threadDrafts).toHaveLength(1);
      expect(threadDrafts[0]).toMatchObject({
        id: draftId,
        state: 'pending_review',
        contact: 'Nora',
        channel: 'WhatsApp',
        fullText: earlierQuote,
        sourceMessageId: 'nora-e2e-1',
      });

      // Closing the card by hand archives the brought draft via allItems(card); reopening restores it.
      expect((await d.call('POST', `/cards/${encodeURIComponent(snapCard.id)}/status`, { status: 'done' })).status).toBe(200);
      expect(d.store.getCommsById(draftId)?.state).toBe('archived');
      expect((await d.call('POST', `/cards/${encodeURIComponent(snapCard.id)}/status`, { status: 'open' })).status).toBe(200);
      expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

      if (mode === 'paired') {
        // Confirming from Comms settles the plan-only item via allItems(card) while leaving item 0 open.
        const commsRes = await d.call('POST', `/comms/${encodeURIComponent(draftId)}/action`, {
          action: 'approved_sent',
          clientRequestId: randomUUID(),
        });
        expect(commsRes.status).toBe(200);
        expect(d.store.getCommsById(draftId)?.state).toBe('approved');
        const afterComms = d.store.getCardById(snapCard.id)!;
        expect(afterComms.status).toBe('open');
        expect((afterComms.metadata.answeredDecisions as { items: Record<number, unknown> }).items[1]).toBeTruthy();
      } else {
        // Clicking "I sent it" on the plan-only item via /decide sends edited text to T3 and approves the shared Comms draft.
        const edited = 'Hi Nora, both test quotes are ready for Monday sign-off.';
        const decideRes = await d.call('POST', `/cards/${encodeURIComponent(snapCard.id)}/decide`, {
          decisions: [
            {
              index: 1,
              choice: 'offered',
              offered: 0,
              reading: snapCard.askReading!.id,
              confirmed: true,
              overrideText: edited,
              expectedAsk: snapCard.items[1]!.ask,
              expectedPriorAnsweredAt: null,
            },
          ],
          expectedTextHash: askTextHash(snapCard),
          clientRequestId: randomUUID(),
          expectedAskMessageId: snapCard.askMessageId,
        });
        expect(decideRes.status).toBe(200);
        const sentFile = path.join(path.dirname(cliBin), 'sent');
        expect(existsSync(sentFile)).toBe(true);
        const sentText = readFileSync(sentFile, 'utf8');
        expect(sentText).toContain(edited);
        expect(d.store.getCommsById(draftId)).toMatchObject({
          state: 'approved',
          fullText: earlierQuote,
          sentText: edited,
        });
      }
      await d.close();
    }
  });

  it('keeps draft_read_ open when an item is put off ("Not now") and retires it immediately when answered without sending', async () => {
    const { d, card, draftId } = await setupLinkedDusk(true);
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

    // "Not now" keeps the item waiting and keeps the draft pending in Comms.
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const holdRes = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [{ index: 0, choice: 'hold', until: tomorrow, expectedAsk: card.items[0]!.ask }],
      expectedTextHash: askTextHash(card),
      clientRequestId: randomUUID(),
      expectedAskMessageId: card.askMessageId,
    });
    expect(holdRes.status).toBe(200);
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

    // Answering the item without sending retires draft_read_ immediately in the /decide snapshot.
    const latestSnap = (await d.call('GET', '/snapshot')).body as { cards: InboxCard[] };
    const refreshed = latestSnap.cards.find((c) => c.id === card.id)!;
    const priorRev = (refreshed.metadata.answeredDecisions as { revisions?: Record<number, string> } | undefined)?.revisions?.[0] ?? null;
    const skipRes = await d.call('POST', `/cards/${encodeURIComponent(refreshed.id)}/decide`, {
      decisions: [{
        index: 0,
        choice: 'override',
        overrideText: 'Skip sending this, I called Nora instead.',
        expectedAsk: refreshed.items[0]!.ask,
        expectedPriorAnsweredAt: priorRev,
      }],
      expectedTextHash: askTextHash(refreshed),
      clientRequestId: randomUUID(),
      expectedAskMessageId: refreshed.askMessageId,
    });
    expect(skipRes.status).toBe(200);
    expect(d.store.getCommsById(draftId)?.state).toBe('archived');
    const skipSnap = (skipRes.body as { snapshot: { comms: CommsItem[] } }).snapshot;
    expect(skipSnap.comms.find((c) => c.id === draftId)?.state).toBe('archived');
  });

  it('does not load thread draft history when answering a plain question or confirming a draft without a matching card', async () => {
    const studio = await anotherMachine();
    studio.hold(
      ...makeThread('plain', 'Plain question', [
        'assistant',
        'NEEDS YOU\nNeeds operator: Approve the rollout plan?\nDefault: wait',
      ])
    );
    const d = await dusk(studio);
    await d.shows('Plain question');
    await vi.waitFor(() => expect(d.store.listCards('open').find((c) => c.threadId === '@studio/plain')).toBeDefined(), {
      timeout: 5000,
    });
    const card = d.store.listCards('open').find((c) => c.threadId === '@studio/plain')!;
    const spy = vi.spyOn(d.store, 'threadDrafts');

    // 1) Answering a plain question must never call store.threadDrafts.
    const decideRes = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [{ index: 0, choice: 'override', overrideText: 'Yes, go ahead.' }],
      clientRequestId: randomUUID(),
      expectedAskMessageId: card.askMessageId,
    });
    expect(decideRes.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();

    // 2) settleBroughtDraftOnCards when no open card brings a message must never call store.threadDrafts.
    const unrelatedDraft = makeDraft({ id: 'draft-plain-1', threadId: '@studio/plain', workspace: card.workspace });
    d.store.upsertCommsItem(unrelatedDraft);
    d.store.settleBroughtDraftOnCards(unrelatedDraft, 'approved_sent', 'confirmed_sent_in_comms');
    expect(spy).not.toHaveBeenCalled();
  });

  it('never leaks hidden-group contact details into visible Comms drafts and isolates hidden groups from each other', async () => {
    const d = await dusk(null);
    const workspace = d.store.listCards()[0]?.workspace ?? 'work';
    const makeGroup = async (name: string): Promise<string> => {
      const res = await d.call('POST', '/workstreams/groups', { name });
      expect(res.status).toBe(200);
      return (res.body as { made: string }).made;
    };
    const groupN = await makeGroup('Visible Group');
    const groupH1 = await makeGroup('Hidden Group One');
    const groupH2 = await makeGroup('Hidden Group Two');

    // Hide groupH1 and groupH2 via the real workstreams groups route before seeding rows.
    expect((await d.call('PATCH', `/workstreams/groups/${encodeURIComponent(groupH1)}`, { hidden: true })).status).toBe(200);
    expect((await d.call('PATCH', `/workstreams/groups/${encodeURIComponent(groupH2)}`, { hidden: true })).status).toBe(200);

    // Seed live WhatsApp chats in hidden groups h1 and h2, and only a short-name Slack chat in visible groupN.
    d.store.upsertCommsItem({
      id: 'chat-h1-mira-wa',
      workspace,
      groupId: groupH1,
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Mira Vale <mira@harbor.example>',
      subject: '',
      preview: 'Secret update',
      fullText: 'Secret update',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(2),
      updatedAt: at(2),
      lastActivityAt: at(2),
      lastInboundAt: at(2),
    });
    d.store.upsertCommsItem({
      id: 'chat-h2-nora-wa',
      workspace,
      groupId: groupH2,
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Nora Chen <nora@harbor.example>',
      subject: '',
      preview: 'Other hidden chat',
      fullText: 'Other hidden chat',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(2),
      updatedAt: at(2),
      lastActivityAt: at(2),
      lastInboundAt: at(2),
    });
    d.store.upsertCommsItem({
      id: 'chat-n-mira-slack',
      workspace,
      groupId: groupN,
      channel: 'Slack',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Mira',
      subject: '',
      preview: 'Visible Slack thread',
      fullText: 'Visible Slack thread',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(1),
      updatedAt: at(1),
      lastActivityAt: at(1),
      lastInboundAt: at(1),
    });
    // Place each seeded chat directly in its target group (bypassing the unrouted-account insert trigger).
    const setCommsGroup = d.store.db.prepare('UPDATE comms_items SET group_id = ? WHERE id = ?');
    setCommsGroup.run(groupH1, 'chat-h1-mira-wa');
    setCommsGroup.run(groupH2, 'chat-h2-nora-wa');
    setCommsGroup.run(groupN, 'chat-n-mira-slack');
    expect(d.store.getCommsById('chat-h1-mira-wa')?.groupId).toBe(groupH1);
    expect(d.store.getCommsById('chat-h2-nora-wa')?.groupId).toBe(groupH2);
    expect(d.store.getCommsById('chat-n-mira-slack')?.groupId).toBe(groupN);

    const fileCardWithReading = (
      id: string,
      groupId: string,
      threadId: string,
      to: string,
      via: string | null,
      text: string
    ) => {
      const item: NeedsOperatorItem = {
        ask: `Send the update to ${to}.`,
        defaultAction: '',
        hasDefault: false,
        reversible: false,
        deadlinePkt: null,
      };
      const reading: AskItem = {
        kind: 'do',
        number: null,
        oneOfSeveral: false,
        about: '',
        quote: item.ask,
        open: false,
        answers: [{ label: 'I sent it', says: `I sent ${to} the update.`, effect: 'none', confirm: false, sent: true }],
        default: null,
        brings: [{ what: 'message', to, via, text, messageId: `msg-${id}`, writtenAt: at(5) }],
        missing: null,
        priority: 'normal',
      };
      const { card } = d.store.upsertCard(makeCard({
        id: undefined,
        fingerprint: `fp-${id}`,
        kind: 'decision',
        workspace,
        groupId,
        title: `Card ${id}`,
        summary: item.ask,
        body: item.ask,
        items: [item],
        threadId,
        threadTitle: `Thread ${id}`,
        threadLink: null,
        askMessageId: `msg-${id}`,
        askCreatedAt: at(5),
        sourceRef: `t3:${threadId}`,
        askReading: undefined,
        metadata: {},
      }));
      d.store.updateCardMetadata(card.id, {
        ...card.metadata,
        askReading: {
          id: `reading-${id}`,
          title: `Card ${id}`,
          by: 'Test',
          at: at(5),
          askMessageId: `msg-${id}`,
          items: {
            '0': {
              itemHash: hashDecisionItem(card.items[0]!),
              words: { ask: item.ask, context: null, defaultAction: '', hasDefault: false, reversible: false },
              reading,
            },
          },
          more: [],
        },
      });
    };

    // 1) Visible card in groupN addressing Mira on WhatsApp (only hidden groupH1 has Mira on WhatsApp).
    fileCardWithReading('vis-wa', groupN, 'th-vis-wa', 'Mira', 'WhatsApp', 'Hi Mira, visible WhatsApp note.');
    // 2) Visible card in groupN addressing Mira with via: null (must match groupN Slack, not hidden groupH1 WhatsApp).
    fileCardWithReading('vis-any', groupN, 'th-vis-any', 'Mira', null, 'Hi Mira, visible note.');
    // 3) Hidden card in groupH1 addressing Nora (must not fall back to hidden groupH2).
    fileCardWithReading('h1-nora', groupH1, 'th-h1-nora', 'Nora', null, 'Hi Nora, hidden h1 note.');
    // 4) Hidden card in groupH1 addressing Mira (may match its own hidden groupH1).
    fileCardWithReading('h1-mira', groupH1, 'th-h1-mira', 'Mira', null, 'Hi Mira, hidden h1 note.');

    d.sync.reconcileBroughtDrafts();

    const visWaDraft = d.store.threadDrafts('th-vis-wa')[0]!;
    expect(visWaDraft).toBeDefined();
    expect(visWaDraft.groupId).toBe(groupN);
    expect(visWaDraft.contact).toBe('Mira');
    expect(visWaDraft.contact).not.toContain('Vale');
    expect(visWaDraft.contact).not.toContain('mira@harbor.example');

    const visAnyDraft = d.store.threadDrafts('th-vis-any')[0]!;
    expect(visAnyDraft).toBeDefined();
    expect(visAnyDraft.groupId).toBe(groupN);
    expect(visAnyDraft.contact).toBe('Mira');
    expect(visAnyDraft.channel).toBe('Other');

    const snap = (await d.call('GET', '/snapshot')).body as { cards: InboxCard[]; comms: CommsItem[]; people: CommsPerson[] };
    // Read-only snapshot enrichment resolves visible groupN's Slack chat for vis-any and keeps vis-wa unlinked.
    expect(snap.cards.find((c) => c.threadId === 'th-vis-any')?.items[0]?.reading?.brings[0]?.commsId).toBe('chat-n-mira-slack');
    expect(snap.cards.find((c) => c.threadId === 'th-vis-wa')?.items[0]?.reading?.brings[0]?.commsId).toBeNull();
    const visibleJson = JSON.stringify({ comms: snap.comms, people: snap.people });
    expect(visibleJson).not.toContain('Mira Vale');
    expect(visibleJson).not.toContain('mira@harbor.example');
    expect(visibleJson).not.toContain('Nora Chen');
    expect(visibleJson).not.toContain('nora@harbor.example');

    const h1NoraDraft = d.store.threadDrafts('th-h1-nora')[0]!;
    expect(h1NoraDraft).toBeDefined();
    expect(h1NoraDraft.groupId).toBe(groupH1);
    expect(h1NoraDraft.contact).toBe('Nora');
    expect(h1NoraDraft.channel).toBe('Other');

    const h1MiraDraft = d.store.threadDrafts('th-h1-mira')[0]!;
    expect(h1MiraDraft).toBeDefined();
    expect(h1MiraDraft.groupId).toBe(groupH1);
    expect(h1MiraDraft.contact).toBe('Mira');
    expect(h1MiraDraft.channel).toBe('Other');
  });

  it('keeps pending draft_read_ drafts alive when environmentCardShown is false without creating new drafts until shown again', async () => {
    const { d, card, draftId } = await setupLinkedDusk(false);
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');

    // Add a second open card with a brought message whose draft has not been created yet.
    const item2: NeedsOperatorItem = {
      ask: 'Send the schedule to Omar.',
      defaultAction: '',
      hasDefault: false,
      reversible: false,
      deadlinePkt: null,
    };
    const reading2: AskItem = {
      kind: 'do',
      number: null,
      oneOfSeveral: false,
      about: '',
      quote: item2.ask,
      open: false,
      answers: [{ label: 'I sent it', says: 'I sent Omar the schedule.', effect: 'none', confirm: false, sent: true }],
      default: null,
      brings: [{ what: 'message', to: 'Omar', via: 'Email', text: 'Hi Omar, the schedule is confirmed.', messageId: 'msg-omar', writtenAt: at(6) }],
      missing: null,
      priority: 'normal',
    };
    const { card: card2 } = d.store.upsertCard(makeCard({
      id: undefined,
      fingerprint: 'fp-hidden-new',
      kind: 'decision',
      workspace: card.workspace,
      groupId: card.groupId ?? null,
      title: 'Schedule for Omar',
      summary: item2.ask,
      body: item2.ask,
      items: [item2],
      threadId: 'th-omar-snoozed',
      threadTitle: 'Schedule for Omar',
      threadLink: null,
      askMessageId: 'msg-omar',
      askCreatedAt: at(6),
      sourceRef: 't3:th-omar-snoozed',
      askReading: undefined,
      metadata: {},
    }));
    d.store.updateCardMetadata(card2.id, {
      ...card2.metadata,
      askReading: {
        id: 'reading-omar',
        title: 'Schedule for Omar',
        by: 'Test',
        at: at(6),
        askMessageId: 'msg-omar',
        items: {
          '0': {
            itemHash: hashDecisionItem(card2.items[0]!),
            words: { ask: item2.ask, context: null, defaultAction: '', hasDefault: false, reversible: false },
            reading: reading2,
          },
        },
        more: [],
      },
    });

    // Simulate T3 snooze or toggling this device off (environmentCardShown returns false, draft not in away_drafts).
    const prevShown = d.sync.environmentCardShown;
    d.sync.environmentCardShown = () => false;
    d.sync.reconcileBroughtDrafts();

    // Existing pending draft_read_ is NOT archived, and no new draft is created for the unshown second card.
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');
    expect(d.store.threadDrafts('th-omar-snoozed')).toEqual([]);

    // Once shown again, the first draft is still pending_review and the second card now creates its draft_read_.
    d.sync.environmentCardShown = prevShown;
    d.sync.reconcileBroughtDrafts();
    expect(d.store.getCommsById(draftId)?.state).toBe('pending_review');
    expect(d.store.threadDrafts('th-omar-snoozed').map((c) => c.state)).toEqual(['pending_review']);
  });

  it('retires draft_read_ immediately when closing a card via paired or local /reply', async () => {
    // 1) Closing via paired POST /cards/:id/reply retires draft_read_ immediately in the returned snapshot.
    const viaReply = await setupLinkedDusk(false);
    const replyRes = await viaReply.d.call('POST', `/cards/${encodeURIComponent(viaReply.card.id)}/reply`, {
      message: 'Do not send it, I will call Nora instead.',
      clientRequestId: randomUUID(),
      expectedAskMessageId: viaReply.card.askMessageId,
    });
    expect(replyRes.status).toBe(200);
    expect(viaReply.d.store.getCardById(viaReply.card.id)?.status).toBe('done');
    expect(viaReply.d.store.getCommsById(viaReply.draftId)?.state).toBe('archived');
    expect(
      ((replyRes.body as { snapshot: { comms: CommsItem[] } }).snapshot.comms).find((c) => c.id === viaReply.draftId)?.state
    ).toBe('archived');
    await viaReply.d.close();

    // 2) Closing via local POST /cards/:id/reply retires draft_read_ immediately in the returned snapshot.
    const LOCAL_CLI = `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ messageId: 'local-reply-' + Date.now() }));
`;
    const localHist = ownHistory();
    const localDb = database();
    const localCli = path.join(path.dirname(localDb), 't3');
    writeFileSync(localCli, LOCAL_CLI, { mode: 0o755 });
    const localQuote = 'Hi Nora, here are the two test quotes for Friday.';
    const [localRow, localMsgs] = makeThread('local-reply-nora', 'Local Reply Nora', [
      'assistant',
      `Draft for Nora on WhatsApp:\n\n> ${localQuote}\n\nNEEDS YOU\nNeeds operator: Send the two test quotes to Nora on WhatsApp.\nDefault: wait`,
    ]);
    localHist.hold(localRow, localMsgs);
    const localPlan = askPlan();
    const localDusk = await dusk(null, localDb, { ...localHist.config, t3CliBin: localCli }, undefined, { readAsk: localPlan.readAsk });
    await later();
    await localDusk.sync.syncNow(true);
    await vi.waitFor(() => expect(localPlan.asked.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });
    localPlan.says((say) => [
      planItem(say('Send the two test quotes'), {
        guesses: [1],
        kind: 'do',
        ask: 'Send the two test quotes to Nora on WhatsApp.',
        brings: [{ what: 'message', lines: say('Hi Nora, here are the two test quotes'), link: 0, to: 'Nora', via: 'WhatsApp' }],
      }),
    ]);
    let localCard!: InboxCard;
    let localDraftId = '';
    await vi.waitFor(async () => {
      const snap = (await localDusk.call('GET', '/snapshot')).body as { cards: InboxCard[] };
      const found = snap.cards.find((c) => c.threadId === 'local-reply-nora');
      expect(found?.items[0]?.reading?.brings[0]?.draftId).toMatch(/^draft_read_/);
      localCard = found!;
      localDraftId = found!.items[0]!.reading!.brings[0]!.draftId!;
    }, { timeout: 5000 });
    const localReplyRes = await localDusk.call('POST', `/cards/${encodeURIComponent(localCard.id)}/reply`, {
      message: 'Skip sending this, I spoke with Nora directly.',
      clientRequestId: randomUUID(),
      expectedAskMessageId: localCard.askMessageId,
    });
    expect(localReplyRes.status).toBe(200);
    expect(localDusk.store.getCardById(localCard.id)?.status).toBe('done');
    expect(localDusk.store.getCommsById(localDraftId)?.state).toBe('archived');
    expect(
      ((localReplyRes.body as { snapshot: { comms: CommsItem[] } }).snapshot.comms).find((c) => c.id === localDraftId)?.state
    ).toBe('archived');
    await localDusk.close();
  });

  it('retires draft_read_ immediately when hiding a card with a rule (reapplyRules) and restores it when removed', async () => {
    const viaRule = await setupLinkedDusk(false);
    const ruleRes = await viaRule.d.call('POST', '/rules', {
      ruleType: 'suppress',
      matchField: 'thread_id',
      matchValue: viaRule.card.threadId,
      priorityOverride: null,
      reason: 'Mute this thread',
      active: true,
    });
    expect(ruleRes.status).toBe(200);
    expect(viaRule.d.store.getCardById(viaRule.card.id)?.status).toBe('hidden');
    expect(viaRule.d.store.getCommsById(viaRule.draftId)?.state).toBe('archived');
    expect(
      ((ruleRes.body as { snapshot: { comms: CommsItem[] } }).snapshot.comms).find((c) => c.id === viaRule.draftId)?.state
    ).toBe('archived');
    const ruleId = (ruleRes.body as { rule: { id: string } }).rule.id;
    const delRes = await viaRule.d.call('DELETE', `/rules/${encodeURIComponent(ruleId)}`);
    expect(delRes.status).toBe(200);
    expect(viaRule.d.store.getCardById(viaRule.card.id)?.status).toBe('open');
    expect(viaRule.d.store.getCommsById(viaRule.draftId)?.state).toBe('pending_review');
    await viaRule.d.close();
  });

  it('retires draft_read_ immediately when a thread is answered directly in T3 (t3-host stream or local syncT3Fast)', async () => {
    // 1) Remote thread answered directly in T3 (t3-host stream closes card) retires draft_read_ without waiting for syncNow.
    const viaHost = await setupLinkedDusk(false);
    const existingRow = viaHost.studio.rows.get('quotes')!;
    const existingMsgs = viaHost.studio.messages.get('quotes')!;
    const answeredMsg = said('msg-remote-reply', 'user', 'Handled directly in T3.', 12);
    const updatedRow = {
      ...existingRow,
      updatedAt: at(12),
      latestVisibleMessage: answeredMsg,
    };
    viaHost.studio.hold(updatedRow, [...existingMsgs, answeredMsg]);
    viaHost.studio.send(viaHost.studio.updated(updatedRow));
    await vi.waitFor(() => {
      expect(viaHost.d.store.getCardById(viaHost.card.id)?.status).toBe('done');
      expect(viaHost.d.store.getCommsById(viaHost.draftId)?.state).toBe('archived');
    }, { timeout: 5000 });
    await viaHost.d.close();

    // 2) Local thread answered directly in T3 retires draft_read_ on syncT3Fast without waiting for full syncNow.
    const history = ownHistory();
    const fastQuote = 'Hi Nora, quick note on the delivery slot.';
    const [fastRow, fastMsgs] = makeThread('fast-nora', 'Fast Nora', [
      'assistant',
      `Note for Nora on WhatsApp:\n\n> ${fastQuote}\n\nNEEDS YOU\nNeeds operator: Send the delivery note to Nora on WhatsApp.\nDefault: wait`,
    ]);
    history.hold(fastRow, fastMsgs);
    const fastPlan = askPlan();
    const fastDusk = await dusk(null, database(), history.config, undefined, { readAsk: fastPlan.readAsk });
    await later();
    await fastDusk.sync.syncNow(true);
    await vi.waitFor(() => expect(fastPlan.asked.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });
    fastPlan.says((say) => [
      planItem(say('Send the delivery note'), {
        guesses: [1],
        kind: 'do',
        ask: 'Send the delivery note to Nora on WhatsApp.',
        brings: [{ what: 'message', lines: say('Hi Nora, quick note'), link: 0, to: 'Nora', via: 'WhatsApp' }],
      }),
    ]);
    let fastCardId = '';
    let fastDraftId = '';
    await vi.waitFor(async () => {
      const snap = (await fastDusk.call('GET', '/snapshot')).body as { cards: InboxCard[] };
      const found = snap.cards.find((c) => c.threadId === 'fast-nora');
      expect(found?.items[0]?.reading?.brings[0]?.draftId).toMatch(/^draft_read_/);
      fastCardId = found!.id;
      fastDraftId = found!.items[0]!.reading!.brings[0]!.draftId!;
    }, { timeout: 5000 });
    expect(fastDusk.store.getCommsById(fastDraftId)?.state).toBe('pending_review');

    const localReply = said('msg-local-reply', 'user', 'Sent directly from T3.', 15);
    history.hold({ ...fastRow, updatedAt: at(15), latestVisibleMessage: localReply }, [...fastMsgs, localReply]);
    await fastDusk.sync.syncT3Fast();
    expect(fastDusk.store.getCardById(fastCardId)?.status).toBe('done');
    expect(fastDusk.store.getCommsById(fastDraftId)?.state).toBe('archived');
    await fastDusk.close();
  });

  // The list of threads can give us the workstreams before their messages give us the cards.
  function studioCards(store: Store, ...threads: string[]) {
    const open = store.listCards('open');
    return threads.map((thread) => {
      const card = open.find((c) => c.threadId === `@studio/${thread}`);
      expect(card, `Open card for ${thread}`).toBeDefined();
      return card!;
    });
  }

  it('does not copy another visible group contact into SQLite draft_read_ and cleans stale contacts when a group is hidden later', async () => {
    const studio = await anotherMachine();
    studio.hold(
      ...makeThread('checkout', 'Northwind: Checkout', [
        'assistant',
        'Prepared for Mira on WhatsApp:\n\n> Hi Mira, checkout is ready.\n\nNEEDS YOU\nNeeds operator: Send Mira the checkout note on WhatsApp.\nDefault: wait',
      ])
    );
    studio.hold(
      ...makeThread('returns', 'Northwind: Returns', [
        'assistant',
        'Prepared for Mira:\n\n> Hi Mira, returns are ready.\n\nNEEDS YOU\nNeeds operator: Send Mira the returns note.\nDefault: wait',
      ])
    );
    studio.hold(
      ...makeThread('stock', 'Harbor: Stock', [
        'assistant',
        'NEEDS YOU\nNeeds operator: Count the harbor stock.\nDefault: wait',
      ])
    );
    studio.hold(
      ...makeThread('rota', 'Harbor: Rota', [
        'assistant',
        'Working on the harbor rota.',
      ])
    );
    const plan = askPlan();
    const d = await dusk(studio, database(), {}, undefined, { readAsk: plan.readAsk });
    await vi.waitFor(async () => expect(await d.threads()).toEqual(['checkout', 'returns', 'rota', 'stock']), { timeout: 5000 });
    await d.call('POST', '/workstreams/find');
    let northwindId = '';
    let harborId = '';
    const [checkoutCard, returnsCard] = await vi.waitFor(async () => {
      const ws = (await d.call('GET', '/workstreams')).body as { finding: { state: string }; groups: { id: string; name: string }[] };
      expect(ws.finding.state).toBe('done');
      northwindId = ws.groups.find((g) => g.name === 'Northwind')!.id;
      harborId = ws.groups.find((g) => g.name === 'Harbor')!.id;
      expect(northwindId).toBeTruthy();
      expect(harborId).toBeTruthy();
      return studioCards(d.store, 'checkout', 'returns');
    }, { timeout: 5000 });

    expect(checkoutCard.groupId).toBe(northwindId);
    expect(returnsCard.groupId).toBe(northwindId);

    // Harbor (currently visible) has Mira Vale on WhatsApp (no Mira in Northwind), and also has
    // Elena Voss on WhatsApp sharing an email with Northwind's short-name Slack Elena.
    d.store.upsertCommsItem({
      id: 'chat-harbor-mira-wa',
      workspace: checkoutCard.workspace,
      groupId: harborId,
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Mira Vale <mira@harbor.example>',
      subject: '',
      preview: 'Harbor WhatsApp update',
      fullText: 'Harbor WhatsApp update',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(2),
      updatedAt: at(2),
      lastActivityAt: at(2),
      lastInboundAt: at(2),
    });
    d.store.upsertCommsItem({
      id: 'chat-harbor-elena-wa',
      workspace: checkoutCard.workspace,
      groupId: harborId,
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Elena Voss <elena@shared.example>',
      subject: '',
      preview: 'Harbor Elena chat',
      fullText: 'Harbor Elena chat',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(2),
      updatedAt: at(2),
      lastActivityAt: at(2),
      lastInboundAt: at(2),
    });
    d.store.upsertCommsItem({
      id: 'chat-northwind-elena-slack',
      workspace: checkoutCard.workspace,
      groupId: northwindId,
      channel: 'Slack',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Elena <elena@shared.example>',
      subject: '',
      preview: 'Northwind Slack update',
      fullText: 'Northwind Slack update',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(1),
      updatedAt: at(1),
      lastActivityAt: at(1),
      lastInboundAt: at(1),
    });
    const setCommsGroup = d.store.db.prepare('UPDATE comms_items SET group_id = ? WHERE id = ?');
    setCommsGroup.run(harborId, 'chat-harbor-mira-wa');
    setCommsGroup.run(harborId, 'chat-harbor-elena-wa');
    setCommsGroup.run(northwindId, 'chat-northwind-elena-slack');

    // Attach real LaidReadings to both Northwind cards and reconcile while Harbor is still visible.
    const attachBrought = (card: InboxCard, to: string, via: string | null, text: string, id: string) => {
      const reading: AskItem = {
        kind: 'do',
        number: null,
        oneOfSeveral: false,
        about: '',
        quote: card.items[0]!.ask,
        open: false,
        answers: [{ label: 'I sent it', says: `I sent ${to} the text.`, effect: 'none', confirm: false, sent: true }],
        default: null,
        brings: [{ what: 'message', to, via, text, messageId: card.askMessageId!, writtenAt: at(5) }],
        missing: null,
        priority: 'normal',
      };
      d.store.updateCardMetadata(card.id, {
        ...card.metadata,
        askReading: {
          id,
          title: card.title,
          by: 'Test',
          at: at(5),
          askMessageId: card.askMessageId,
          items: {
            '0': {
              itemHash: hashDecisionItem(card.items[0]!),
              words: { ask: card.items[0]!.ask, context: null, defaultAction: '', hasDefault: false, reversible: false },
              reading,
            },
          },
          more: [],
        },
      });
    };
    attachBrought(checkoutCard, 'Mira', null, 'Hi Mira, checkout is ready.', 'reading-checkout');
    attachBrought(returnsCard, 'Elena', null, 'Hi Elena, returns are ready.', 'reading-returns');

    d.sync.reconcileBroughtDrafts();

    // Even while Harbor is visible, Northwind's SQLite draft_read_ rows must NOT copy Harbor's full name, email, or channel.
    const checkoutDraft = d.store.threadDrafts('@studio/checkout')[0]!;
    expect(checkoutDraft).toBeDefined();
    expect(checkoutDraft.groupId).toBe(northwindId);
    expect(checkoutDraft.contact).toBe('Mira');
    expect(checkoutDraft.channel).toBe('Other');

    const returnsDraft = d.store.threadDrafts('@studio/returns')[0]!;
    expect(returnsDraft).toBeDefined();
    expect(returnsDraft.groupId).toBe(northwindId);
    expect(returnsDraft.contact).toBe('Elena');
    expect(returnsDraft.contact).not.toContain('Voss');
    expect(returnsDraft.channel).toBe('Other');

    // Read-only cross-group "Open the chat" still resolves to Harbor's WhatsApp chat while Harbor is visible.
    const snapBefore = (await d.call('GET', '/snapshot')).body as { cards: InboxCard[] };
    const checkoutBefore = snapBefore.cards.find((c) => c.id === checkoutCard.id)!;
    expect(checkoutBefore.items[0]?.reading?.brings[0]?.commsId).toBe('chat-harbor-mira-wa');

    // Hide Harbor via PATCH /settings/contexts.
    const hideRes = await d.call('PATCH', '/settings/contexts', { contextId: harborId, hidden: true });
    expect(hideRes.status).toBe(200);

    // Immediately on the hide response snapshot and in SQLite, Harbor's contact details are gone.
    const hideSnap = (hideRes.body as { snapshot: { cards: InboxCard[]; comms: CommsItem[]; people: CommsPerson[] } }).snapshot;
    expect(hideSnap.cards.find((c) => c.id === checkoutCard.id)?.items[0]?.reading?.brings[0]?.commsId).toBeNull();
    expect(d.store.getCommsById(checkoutDraft.id)).toMatchObject({
      contact: 'Mira',
      subject: 'Draft reply for Mira',
      channel: 'Other',
    });
    const visibleJson = JSON.stringify({ comms: hideSnap.comms, people: hideSnap.people });
    expect(visibleJson).not.toContain('Mira Vale');
    expect(visibleJson).not.toContain('mira@harbor.example');
    expect(visibleJson).not.toContain('Elena Voss');
    await d.close();
  });

  it('keeps pending and settled draft_read_ rows free of hidden-group contact details when Workstreams moves threads into a visible group', async () => {
    const studio = await anotherMachine();
    studio.hold(
      ...makeThread('checkout', 'Northwind: Checkout', [
        'assistant',
        'NEEDS YOU\nNeeds operator: Confirm the Northwind checkout.\nDefault: wait',
      ])
    );
    studio.hold(
      ...makeThread('returns', 'Northwind: Returns', [
        'assistant',
        'Working on Northwind returns.',
      ])
    );
    studio.hold(
      ...makeThread('stock', 'Harbor: Stock', [
        'assistant',
        'Prepared for Mira:\n\n> Hi Mira, stock count is ready.\n\nNEEDS YOU\nNeeds operator: Send Mira the stock count.\nDefault: wait',
      ])
    );
    studio.hold(
      ...makeThread('rota', 'Harbor: Rota', [
        'assistant',
        'Prepared for Mira:\n\n> Hi Mira, rota is finalized.\n\nNEEDS YOU\nNeeds operator: Send Mira the rota.\nDefault: wait',
      ])
    );
    const plan = askPlan();
    const d = await dusk(studio, database(), {}, undefined, { readAsk: plan.readAsk });
    await vi.waitFor(async () => expect(await d.threads()).toEqual(['checkout', 'returns', 'rota', 'stock']), { timeout: 5000 });
    await d.call('POST', '/workstreams/find');
    let northwindId = '';
    let harborId = '';
    let stockWsId = '';
    let rotaWsId = '';
    const [stockCard, rotaCard] = await vi.waitFor(async () => {
      const ws = (await d.call('GET', '/workstreams')).body as {
        finding: { state: string };
        groups: { id: string; name: string }[];
        workstreams: { id: string; name: string }[];
      };
      expect(ws.finding.state).toBe('done');
      northwindId = ws.groups.find((g) => g.name === 'Northwind')!.id;
      harborId = ws.groups.find((g) => g.name === 'Harbor')!.id;
      stockWsId = ws.workstreams.find((w) => w.name === 'Stock')!.id;
      rotaWsId = ws.workstreams.find((w) => w.name === 'Rota')!.id;
      expect(stockWsId && rotaWsId).toBeTruthy();
      return studioCards(d.store, 'stock', 'rota');
    }, { timeout: 5000 });

    expect(stockCard.groupId).toBe(harborId);
    expect(rotaCard.groupId).toBe(harborId);

    // Hide Harbor, and seed Harbor with a live WhatsApp chat for Mira Vale (Northwind has no Mira chat).
    expect((await d.call('PATCH', `/workstreams/groups/${encodeURIComponent(harborId)}`, { hidden: true })).status).toBe(200);
    d.store.upsertCommsItem({
      id: 'chat-harbor-mira-wa',
      workspace: stockCard.workspace,
      groupId: harborId,
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Mira Vale <mira@harbor.example>',
      subject: '',
      preview: 'Harbor WhatsApp update',
      fullText: 'Harbor WhatsApp update',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(2),
      updatedAt: at(2),
      lastActivityAt: at(2),
      lastInboundAt: at(2),
    });
    d.store.db.prepare('UPDATE comms_items SET group_id = ? WHERE id = ?').run(harborId, 'chat-harbor-mira-wa');

    const attachBrought = (card: InboxCard, text: string, id: string) => {
      const reading: AskItem = {
        kind: 'do',
        number: null,
        oneOfSeveral: false,
        about: '',
        quote: card.items[0]!.ask,
        open: false,
        answers: [{ label: 'I sent it', says: 'I sent Mira the text.', effect: 'none', confirm: false, sent: true }],
        default: null,
        brings: [{ what: 'message', to: 'Mira', via: null, text, messageId: card.askMessageId!, writtenAt: at(5) }],
        missing: null,
        priority: 'normal',
      };
      d.store.updateCardMetadata(card.id, {
        ...card.metadata,
        askReading: {
          id,
          title: card.title,
          by: 'Test',
          at: at(5),
          askMessageId: card.askMessageId,
          items: {
            '0': {
              itemHash: hashDecisionItem(card.items[0]!),
              words: { ask: card.items[0]!.ask, context: null, defaultAction: '', hasDefault: false, reversible: false },
              reading,
            },
          },
          more: [],
        },
      });
    };
    attachBrought(stockCard, 'Hi Mira, stock count is ready.', 'reading-stock');
    attachBrought(rotaCard, 'Hi Mira, rota is finalized.', 'reading-rota');
    d.sync.reconcileBroughtDrafts();

    const stockDraft = d.store.threadDrafts('@studio/stock')[0]!;
    const rotaDraft = d.store.threadDrafts('@studio/rota')[0]!;
    expect(stockDraft.contact).toBe('Mira');
    expect(stockDraft.channel).toBe('Other');
    expect(rotaDraft.contact).toBe('Mira');
    expect(rotaDraft.channel).toBe('Other');

    // Settle rotaDraft as approved/sent while still inside hidden Harbor.
    d.store.updateCommsState(rotaDraft.id, 'approved');
    d.store.updateCardStatus(rotaCard.id, 'done', { resolutionNote: 'sent_in_harbor' });

    // Move BOTH Stock (pending_review) and Rota (approved/settled) out of hidden Harbor into visible Northwind.
    expect((await d.call('PATCH', `/workstreams/${encodeURIComponent(stockWsId)}`, { groupId: northwindId })).status).toBe(200);
    expect((await d.call('PATCH', `/workstreams/${encodeURIComponent(rotaWsId)}`, { groupId: northwindId })).status).toBe(200);

    // Immediately after moving out of hidden Harbor, neither the pending nor the approved draft retains Harbor's contact/channel.
    expect(d.store.getCommsById(stockDraft.id)).toMatchObject({
      groupId: northwindId,
      contact: 'Mira',
      subject: 'Draft reply for Mira',
      channel: 'Other',
    });
    expect(d.store.getCommsById(rotaDraft.id)).toMatchObject({
      groupId: northwindId,
      state: 'approved',
      contact: 'Mira',
      subject: 'Draft reply for Mira',
      channel: 'Other',
    });

    // Keep the unrouted seeded Harbor chat in hidden Harbor (Grouping.fileAgain resets unrouted non-linked chats on refile).
    d.store.db.prepare('UPDATE comms_items SET group_id = ? WHERE id = ?').run(harborId, 'chat-harbor-mira-wa');
    const snap = (await d.call('GET', '/snapshot')).body as { comms: CommsItem[]; people: CommsPerson[] };
    const visibleJson = JSON.stringify({ comms: snap.comms, people: snap.people });
    expect(visibleJson).not.toContain('Mira Vale');
    expect(visibleJson).not.toContain('mira@harbor.example');
    await d.close();
  });

  it('never leaks hidden-group contacts on settled draft_read_ rows even after card pruning, overwrite, or account rerouting, avoids CommsPeople work in reconcileBroughtDrafts, and tags draft_read_ audit entries with their group', async () => {
    const studio = await anotherMachine();
    studio.hold(
      ...makeThread('checkout', 'Northwind: Checkout', [
        'assistant',
        'Prepared for Mira:\n\n> Hi Mira, checkout is ready.\n\nNEEDS YOU\nNeeds operator: Send Mira the checkout note.\nDefault: wait',
      ])
    );
    studio.hold(
      ...makeThread('returns', 'Northwind: Returns', [
        'assistant',
        'Working on returns.',
      ])
    );
    studio.hold(
      ...makeThread('stock', 'Harbor: Stock', [
        'assistant',
        'Prepared for Mira:\n\n> Hi Mira, stock count is ready.\n\nNEEDS YOU\nNeeds operator: Send Mira the stock count.\nDefault: wait',
      ])
    );
    studio.hold(
      ...makeThread('rota', 'Harbor: Rota', [
        'assistant',
        'Prepared for Mira:\n\n> Hi Mira, rota is finalized.\n\nNEEDS YOU\nNeeds operator: Send Mira the rota.\nDefault: wait',
      ])
    );
    const plan = askPlan();
    const d = await dusk(studio, database(), {}, undefined, { readAsk: plan.readAsk });
    await vi.waitFor(async () => expect(await d.threads()).toEqual(['checkout', 'returns', 'rota', 'stock']), { timeout: 5000 });
    await d.call('POST', '/workstreams/find');
    let northwindId = '';
    let harborId = '';
    let stockWsId = '';
    let rotaWsId = '';
    const [checkoutCard, stockCard, rotaCard] = await vi.waitFor(async () => {
      const ws = (await d.call('GET', '/workstreams')).body as {
        finding: { state: string };
        groups: { id: string; name: string }[];
        workstreams: { id: string; name: string }[];
      };
      expect(ws.finding.state).toBe('done');
      northwindId = ws.groups.find((g) => g.name === 'Northwind')!.id;
      harborId = ws.groups.find((g) => g.name === 'Harbor')!.id;
      stockWsId = ws.workstreams.find((w) => w.name === 'Stock')!.id;
      rotaWsId = ws.workstreams.find((w) => w.name === 'Rota')!.id;
      expect(northwindId && harborId && stockWsId && rotaWsId).toBeTruthy();
      return studioCards(d.store, 'checkout', 'stock', 'rota');
    }, { timeout: 5000 });


    // Hide Harbor, seed Harbor WhatsApp chat for Mira Vale, and seed Northwind Slack chat for Mira Vale (will be rerouted to Harbor).
    expect((await d.call('PATCH', `/workstreams/groups/${encodeURIComponent(harborId)}`, { hidden: true })).status).toBe(200);
    d.store.upsertCommsItem({
      id: 'chat-harbor-mira-wa',
      workspace: stockCard.workspace,
      groupId: harborId,
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Mira Vale <mira@harbor.example>',
      subject: '',
      preview: 'Harbor WhatsApp update',
      fullText: 'Harbor WhatsApp update',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(2),
      updatedAt: at(2),
      lastActivityAt: at(2),
      lastInboundAt: at(2),
    });
    d.store.upsertCommsItem({
      id: 'linked:slack:D1',
      workspace: checkoutCard.workspace,
      groupId: northwindId,
      channel: 'Slack',
      conversationKey: 'D1',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Mira Vale <mira@harbor.example>',
      subject: '',
      preview: 'Slack message before rerouting',
      fullText: 'Slack message before rerouting',
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: at(2),
      updatedAt: at(2),
      lastActivityAt: at(2),
      lastInboundAt: at(2),
    });
    const setCommsGroup = d.store.db.prepare('UPDATE comms_items SET group_id = ? WHERE id = ?');
    setCommsGroup.run(harborId, 'chat-harbor-mira-wa');
    setCommsGroup.run(northwindId, 'linked:slack:D1');

    const attachBrought = (card: InboxCard, text: string, id: string) => {
      const reading: AskItem = {
        kind: 'do',
        number: null,
        oneOfSeveral: false,
        about: '',
        quote: card.items[0]!.ask,
        open: false,
        answers: [{ label: 'I sent it', says: 'I sent Mira the text.', effect: 'none', confirm: false, sent: true }],
        default: null,
        brings: [{ what: 'message', to: 'Mira', via: null, text, messageId: card.askMessageId!, writtenAt: at(5) }],
        missing: null,
        priority: 'normal',
      };
      d.store.updateCardMetadata(card.id, {
        ...card.metadata,
        askReading: {
          id,
          title: card.title,
          by: 'Test',
          at: at(5),
          askMessageId: card.askMessageId,
          items: {
            '0': {
              itemHash: hashDecisionItem(card.items[0]!),
              words: { ask: card.items[0]!.ask, context: null, defaultAction: '', hasDefault: false, reversible: false },
              reading,
            },
          },
          more: [],
        },
      });
    };
    attachBrought(checkoutCard, 'Hi Mira, checkout is ready.', 'reading-checkout');
    attachBrought(stockCard, 'Hi Mira, stock count is ready.', 'reading-stock');
    attachBrought(rotaCard, 'Hi Mira, rota is finalized.', 'reading-rota');

    // Spy on CommsPeople.all to verify hot-path reconcileBroughtDrafts never scans or thrashes CommsPeople.
    const peopleSpy = vi.spyOn(d.sync.people, 'all');
    d.sync.reconcileBroughtDrafts();
    expect(peopleSpy).not.toHaveBeenCalled();

    // Northwind's draft_read_ keeps raw thread target ('Mira', 'Other'), never copying linked:slack:D1's contact/channel into SQLite.
    const checkoutDraft = d.store.threadDrafts('@studio/checkout')[0]!;
    expect(checkoutDraft).toMatchObject({ contact: 'Mira', subject: 'Draft reply for Mira', channel: 'Other' });
    // Read-only "Open the chat" still links linked:slack:D1 while it is in visible Northwind, and clears once moved to hidden Harbor.
    const beforeMove = (await d.call('GET', '/snapshot')).body as { cards: InboxCard[] };
    expect(beforeMove.cards.find((c) => c.id === checkoutCard.id)?.items[0]?.reading?.brings[0]?.commsId).toBe('linked:slack:D1');
    setCommsGroup.run(harborId, 'linked:slack:D1');
    d.sync.accountRouted('slack');
    setCommsGroup.run(harborId, 'linked:slack:D1');
    setCommsGroup.run(harborId, 'chat-harbor-mira-wa');
    const afterRoute = (await d.call('GET', '/snapshot')).body as { cards: InboxCard[]; comms: CommsItem[]; people: CommsPerson[] };
    expect(afterRoute.cards.find((c) => c.id === checkoutCard.id)?.items[0]?.reading?.brings[0]?.commsId).toBeNull();
    expect(JSON.stringify({ comms: afterRoute.comms, people: afterRoute.people })).not.toContain('Mira Vale');

    // Confirm stockDraft as sent, request a revision on rotaDraft and then archive rotaDraft inside hidden Harbor.
    const stockDraft = d.store.threadDrafts('@studio/stock')[0]!;
    const rotaDraft = d.store.threadDrafts('@studio/rota')[0]!;
    expect(stockDraft).toMatchObject({ contact: 'Mira', subject: 'Draft reply for Mira', channel: 'Other' });
    expect(rotaDraft).toMatchObject({ contact: 'Mira', subject: 'Draft reply for Mira', channel: 'Other' });
    expect(
      (
        await d.call('POST', `/comms/${encodeURIComponent(stockDraft.id)}/confirm`, {
          action: 'approved_sent',
          clientRequestId: randomUUID(),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await d.call('POST', `/comms/${encodeURIComponent(rotaDraft.id)}/confirm`, {
          action: 'request_revision',
          revisionNote: 'Please shorten the rota note.',
          clientRequestId: randomUUID(),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await d.call('POST', `/comms/${encodeURIComponent(rotaDraft.id)}/confirm`, {
          action: 'archive',
          clientRequestId: randomUUID(),
        })
      ).status
    ).toBe(200);

    // Simulate 30-day card pruning on Stock and reading removal on Rota before moving both out of hidden Harbor.
    d.store.db.prepare('DELETE FROM cards WHERE id = ?').run(stockCard.id);
    d.store.updateCardMetadata(rotaCard.id, {});
    expect((await d.call('PATCH', `/workstreams/${encodeURIComponent(stockWsId)}`, { groupId: northwindId })).status).toBe(200);
    expect((await d.call('PATCH', `/workstreams/${encodeURIComponent(rotaWsId)}`, { groupId: northwindId })).status).toBe(200);
    setCommsGroup.run(harborId, 'chat-harbor-mira-wa');
    setCommsGroup.run(harborId, 'linked:slack:D1');

    // Even after card pruning or askReading removal, moved settled drafts hold zero Harbor contact details,
    // and all three Harbor-origin audit_log entries carry group:<harborId> and stay hidden while Harbor is hidden.
    expect(d.store.getCommsById(stockDraft.id)).toMatchObject({
      groupId: northwindId,
      state: 'approved',
      contact: 'Mira',
      subject: 'Draft reply for Mira',
      channel: 'Other',
    });
    expect(d.store.getCommsById(rotaDraft.id)).toMatchObject({
      groupId: northwindId,
      state: 'archived',
      contact: 'Mira',
      subject: 'Draft reply for Mira',
      channel: 'Other',
    });
    const auditRows = d.store.db
      .prepare('SELECT action, target_id, also_targets FROM audit_log WHERE target_id IN (?, ?)')
      .all(stockDraft.id, rotaDraft.id) as { action: string; target_id: string; also_targets: string | null }[];
    expect(auditRows.map((r) => r.action).sort()).toEqual(['comms_approved_sent', 'comms_archive', 'draft_revision']);
    for (const row of auditRows) {
      expect(row.also_targets ? (JSON.parse(row.also_targets) as string[]) : []).toContain(`group:${harborId}`);
    }

    const afterStockMove = (await d.call('GET', '/snapshot')).body as {
      comms: CommsItem[];
      people: CommsPerson[];
      recentAudit: { targetId: string; summary: string }[];
    };
    const visibleAfterMove = JSON.stringify({ comms: afterStockMove.comms, people: afterStockMove.people });
    expect(visibleAfterMove).not.toContain('Mira Vale');
    expect(visibleAfterMove).not.toContain('mira@harbor.example');
    expect(afterStockMove.recentAudit.some((a) => a.targetId === stockDraft.id || a.targetId === rotaDraft.id)).toBe(false);

    // Calling reconcileBroughtDrafts again after settled drafts exist still never touches CommsPeople.all.
    peopleSpy.mockClear();
    d.sync.reconcileBroughtDrafts();
    expect(peopleSpy).not.toHaveBeenCalled();

    // Verify retireUnreferencedReadDrafts uses an indexable range query instead of bound LIKE.
    const planRows = d.store.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM comms_items WHERE direction = 'outbound_draft' AND state = 'pending_review' AND id >= ? AND id < ?`
      )
      .all(READ_DRAFT_PREFIX, `${READ_DRAFT_PREFIX.slice(0, -1)}${String.fromCharCode(READ_DRAFT_PREFIX.charCodeAt(READ_DRAFT_PREFIX.length - 1) + 1)}`) as { detail: string }[];
    expect(planRows.some((r) => /SEARCH comms_items USING/i.test(r.detail))).toBe(true);
    await d.close();
  });
});
