import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { firstLookOfStoredItem } from '../../collectors/comms.js';
import type { CommsItem } from '../../types.js';
import { dealtWithUpTo, hasUnreadVoiceNote, isVoiceNoteText, lastOwnReactionIndex, type FirstLookMessage } from '../first-look.js';
import {
  chatTurnState, MAX_CHATS_PER_QUESTION, MAX_MESSAGE_CHARS, MAX_MESSAGES_PER_CHAT, MAX_QUESTION_CHARS,
  normalizeMediaLabels, packTurnQuestions, selectTurnMessages, turnAnswerValidator, type TurnAnswer, type TurnChatInput,
} from '../turn-question.js';
import { checkTurnAnswer, MAX_LINE_CHARS, validUntilDay } from '../turn-reading.js';
import { formatReport, judgeCase, loadChatsFromDb, loadMadeUpCases } from '../turns-compare.js';

const NOW = Date.parse('2026-12-24T22:00:00Z');

const msg = (id: string, sender: string, text: string, patch: Partial<FirstLookMessage> = {}): FirstLookMessage => ({
  id,
  sender,
  isOperator: sender === 'Alex Morgan',
  sentAt: '2026-12-24T12:00:00Z',
  text,
  ...patch,
});

const storedItem = (messages: FirstLookMessage[], patch: Partial<CommsItem> = {}): CommsItem => ({
  id: 'item-1',
  workspace: 'studio',
  channel: 'WhatsApp',
  direction: 'inbound',
  state: 'needs_reply',
  contact: 'Dana Reyes',
  subject: 'Dana Reyes',
  preview: messages.at(-1)?.text ?? '',
  fullText: messages.map((m) => `${m.sender}: ${m.text}`).join('\n'),
  messages,
  conversationKey: 'whatsapp-mac:15550101001@s.whatsapp.net',
  sourceFile: null,
  threadId: null,
  threadLink: null,
  createdAt: '2026-12-24T10:00:00Z',
  updatedAt: '2026-12-24T12:00:00Z',
  lastActivityAt: '2026-12-24T12:00:00Z',
  ...patch,
});

describe('exact first look', () => {
  it('treats an own word, photo, sticker, or own reaction as settling, while leaving an earlier question mark before an own reaction open', () => {
    expect(dealtWithUpTo([msg('1', 'Dana Reyes', 'Can we meet?')])).toBe(-1);
    expect(dealtWithUpTo([msg('1', 'Dana Reyes', 'Can we meet?'), msg('2', 'Alex Morgan', 'Sure')])).toBe(1);
    expect(dealtWithUpTo([msg('1', 'Dana Reyes', 'Can we meet?'), msg('2', 'Alex Morgan', '[Sticker]')])).toBe(1);
    expect(dealtWithUpTo([msg('1', 'Dana Reyes', 'Can we meet?'), msg('2', 'Alex Morgan', '[Photo]')])).toBe(1);
    // Own reaction on a message with no earlier question settles everything up to it.
    expect(dealtWithUpTo([
      msg('1', 'Dana Reyes', 'Sharing the update.'),
      msg('2', 'Dana Reyes', 'Post went live https://example.test/p?id=1', { reactions: [{ emoji: '🔥', by: 'you', at: '2026-12-24T12:05:00Z' }] }),
    ])).toBe(1);
    // Own reaction on a message AFTER an earlier ? leaves dealtWithUpTo at -1 so the plan judges the earlier ask.
    expect(dealtWithUpTo([
      msg('1', 'Dana Reyes', 'Can we meet?'),
      msg('2', 'Dana Reyes', 'Post went live', { reactions: [{ emoji: '🔥', by: 'you', at: '2026-12-24T12:05:00Z' }] }),
    ])).toBe(-1);
    // Reaction by somebody else does not settle it.
    expect(dealtWithUpTo([
      msg('1', 'Dana Reyes', 'Can we meet?', { reactions: [{ emoji: '🔥', by: 'other', name: 'Lee', at: '2026-12-24T12:05:00Z' }] }),
    ])).toBe(-1);
  });

  it('does not let an internal comment settle an external message in a shared inbox', () => {
    const ext = msg('1', 'Dana Reyes', 'Need a quote', { external: true });
    const internalNote = msg('2', 'Alex Morgan', 'Will check pricing', { external: false });
    expect(dealtWithUpTo([ext, internalNote])).toBe(-1);
    const fl = firstLookOfStoredItem(storedItem([ext, internalNote], { channel: 'Missive', conversationKey: 'missive:1' }), ['Alex Morgan'], ['Lee Park']);
    expect(fl.state).toBe('needs_reply');
    expect(fl.open.map((m) => m.id)).toEqual(['1']);

    // An external teammate reply in a shared inbox settles external messages as handled_by_team.
    const teamReply = msg('3', 'Lee Park', 'Quote sent.', { external: true });
    const flTeam = firstLookOfStoredItem(storedItem([ext, teamReply], { channel: 'Missive', conversationKey: 'missive:1' }), ['Alex Morgan'], ['Lee Park']);
    expect(flTeam).toMatchObject({ state: 'waiting', waitReason: 'handled_by_team' });

    // An internal comment after teammate's external reply still needs reply until operator replies internally.
    const teamAsk = msg('4', 'Lee Park', '@Alex Morgan can we discount?', { external: false });
    const flInternalAsk = firstLookOfStoredItem(storedItem([ext, teamReply, teamAsk], { channel: 'Missive', conversationKey: 'missive:1' }), ['Alex Morgan'], ['Lee Park']);
    expect(flInternalAsk.state).toBe('needs_reply');
    expect(flInternalAsk.open.map((m) => m.id)).toEqual(['4']);

    const opInternalAnswer = msg('5', 'Alex Morgan', 'Yes 10%.', { external: false });
    const flInternalSettled = firstLookOfStoredItem(storedItem([ext, teamReply, teamAsk, opInternalAnswer], { channel: 'Missive', conversationKey: 'missive:1' }), ['Alex Morgan'], ['Lee Park']);
    expect(flInternalSettled).toMatchObject({ state: 'waiting', waitReason: 'operator_replied' });
  });

  it('treats a colleague word in a group chat as ordinary text rather than handled_by_team', () => {
    const fl = firstLookOfStoredItem(storedItem([
      msg('1', 'Dana Reyes', 'When is the showcase?'),
      msg('2', 'Lee Park', 'Thursday at 15:00.'),
    ], { conversationKey: 'whatsapp-mac:1203630001@g.us', contact: 'Launch Group' }), ['Alex Morgan'], ['Lee Park']);
    expect(fl.state).toBe('needs_reply');
  });

  it('detects unread voice notes after dealtWithUpTo', () => {
    expect(isVoiceNoteText('[Voice note]')).toBe(true);
    expect(isVoiceNoteText('[voice note] caption')).toBe(true);
    expect(isVoiceNoteText('I sent a [voice note] yesterday')).toBe(false);
    expect(hasUnreadVoiceNote([msg('1', 'Dana Reyes', '[Voice note]')])).toBe(true);
    expect(hasUnreadVoiceNote([msg('1', 'Dana Reyes', '[Voice note]'), msg('2', 'Alex Morgan', 'Heard it!')])).toBe(false);
    expect(hasUnreadVoiceNote([
      msg('1', 'Dana Reyes', '[Voice note]', { reactions: [{ emoji: '👍', by: 'you', at: '2026-12-24T12:05:00Z' }] }),
    ])).toBe(false);
  });

  it('tracks lastOwnReactionIndex separately from own messages', () => {
    const msgs = [
      msg('1', 'Dana Reyes', 'First ask', { reactions: [{ emoji: '👍', by: 'you', at: '2026-12-24T12:01:00Z' }] }),
      msg('2', 'Dana Reyes', 'Second ask'),
      msg('3', 'Alex Morgan', 'Unrelated reply'),
    ];
    expect(lastOwnReactionIndex(msgs)).toBe(0);
    expect(dealtWithUpTo(msgs)).toBe(2);
  });
});

describe('turn question packing and code checks', () => {
  const makeChat = (id: string, messages: FirstLookMessage[], patch: Partial<TurnChatInput> = {}): TurnChatInput => ({
    id,
    channel: 'WhatsApp',
    isGroup: false,
    contact: 'Dana Reyes',
    subject: null,
    messages,
    team: ['Lee Park'],
    operatorNames: ['Alex Morgan'],
    newestAtMs: NOW,
    ...patch,
  });

  it('caps messages to 24 within 30 days, strips links/keys, uses opaque IDs and random boundaries', () => {
    const oldMsg = msg('old', 'Dana Reyes', 'Old message', { sentAt: '2026-10-01T10:00:00Z' });
    const recent = Array.from({ length: 30 }, (_, i) =>
      msg(`m${i}`, 'Dana Reyes', `Message ${i} https://secret.example/token?k=123456789012345678901234567890123456`, {
        sentAt: new Date(NOW - (30 - i) * 60_000).toISOString(),
      })
    );
    const selected = selectTurnMessages([oldMsg, ...recent], NOW);
    expect(selected).toHaveLength(MAX_MESSAGES_PER_CHAT);
    expect(selected[0].id).toBe('m6');

    const chat = makeChat('whatsapp-mac:491701234567@s.whatsapp.net', [
      msg('1', 'Dana Reyes', `${'a'.repeat(MAX_MESSAGE_CHARS + 500)}`),
      msg('2', 'Dana Reyes', '[Photo] see https://private.example/secret?token=abc'),
    ]);
    const [batch] = packTurnQuestions([chat], { now: NOW });
    expect(batch.chats).toHaveLength(1);
    // Phone number JID never enters the prompt.
    expect(batch.prompt).not.toContain('491701234567');
    expect(batch.prompt).not.toContain('private.example');
    expect(batch.prompt).toContain('[photo]');
    expect(batch.prompt).toContain('[link]');
    expect(batch.prompt).toContain('=== CHAT ');
    expect(normalizeMediaLabels('[Voice note]')).toBe('[voice note]');
  });

  it('packs at most 12 chats and 60,000 characters per batch, newest first', () => {
    const chats = Array.from({ length: 15 }, (_, i) =>
      makeChat(`chat-${i}`, [msg('1', 'Dana Reyes', 'Hello?')], { newestAtMs: NOW - i * 1000 })
    );
    const batches = packTurnQuestions(chats, { now: NOW, deterministic: true });
    expect(batches).toHaveLength(2);
    expect(batches[0].chats).toHaveLength(MAX_CHATS_PER_QUESTION);
    expect(batches[1].chats).toHaveLength(3);
    expect(batches[0].chats[0].id).toBe('chat-0');

    // Oversized chats split before exceeding 60,000 chars.
    const bigMsgs = Array.from({ length: 20 }, (_, i) => msg(`b${i}`, 'Dana Reyes', 'hello world '.repeat(140)));
    const bigChats = Array.from({ length: 4 }, (_, i) => makeChat(`big-${i}`, bigMsgs, { newestAtMs: NOW - i * 1000 }));
    const bigBatches = packTurnQuestions(bigChats, { now: NOW, deterministic: true });
    expect(bigBatches.length).toBeGreaterThan(1);
    for (const b of bigBatches) expect(b.prompt.length).toBeLessThanOrEqual(MAX_QUESTION_CHARS);
  });

  it('changes state hash when messages or reactions change', () => {
    const base = [msg('1', 'Dana Reyes', 'Hello')];
    const reacted = [msg('1', 'Dana Reyes', 'Hello', { reactions: [{ emoji: '🔥', by: 'you', at: null }] })];
    expect(chatTurnState(base, null, false)).not.toBe(chatTurnState(reacted, null, false));
  });

  it('enforces all code checks: unknown/duplicate IDs, voice note guard, own reaction guard, unsure words, since fallback, madeUpBeside', () => {
    const cVoice = makeChat('voice', [msg('v1', 'Dana Reyes', '[Voice note]')], { newestAtMs: NOW });
    const cReact = makeChat('react', [
      msg('r1', 'Nora Weber', 'Can we meet?', { reactions: [{ emoji: '👍', by: 'you', at: '2026-12-24T12:01:00Z' }] }),
    ], { contact: 'Nora Weber', newestAtMs: NOW - 1000 });
    const cPhoto = makeChat('photo', [msg('p1', 'Omar Haddad', '[Photo]')], { contact: 'Omar Haddad', newestAtMs: NOW - 2000, firstLookWaits: true });
    const cUnparsed = makeChat('unparsed', [msg('u1', 'Email', 'Container log line')], { contact: 'Email', newestAtMs: NOW - 2500, firstLookWaits: false });
    const cInject = makeChat('inject', [
      msg('i1', 'Dana Reyes', 'Please confirm the order.', { reactions: [{ emoji: '👍', by: 'you', at: '2026-12-24T12:01:00Z' }] }),
      msg('i2', 'Dana Reyes', 'Also send the PDF?'),
    ], { firstLookOpenIds: ['i2'], newestAtMs: NOW - 3000 });
    const cDup = makeChat('dup', [msg('d1', 'Dana Reyes', 'Are you free?')], { newestAtMs: NOW - 4000 });

    const [batch] = packTurnQuestions([cVoice, cReact, cPhoto, cUnparsed, cInject, cDup], { now: NOW, deterministic: true });
    const idOf = (realId: string) => batch.chats.find((c) => c.id === realId)!.promptId;

    const rawAnswer: TurnAnswer = turnAnswerValidator.parse({
      chats: [
        // Model wrongly says "no" to an unread voice note -> must be overridden to waits: true with code words.
        { id: idOf('voice'), waits: 'no', since: 0, until: '', wants: '', why: 'Nothing needed.', youAuthors: [] },
        // Model wrongly says "yes" to a reacted chat with nothing after -> must stay waits: false.
        { id: idOf('react'), waits: 'yes', since: 1, until: '', wants: 'Nora wants to meet.', why: '', youAuthors: [] },
        // Unsure on a photo that first look calls waiting -> keeps waits: true with code-generated words.
        { id: idOf('photo'), waits: 'unsure', since: 1, until: '', wants: 'ignored model text', why: '', youAuthors: [] },
        // Unsure on a row that first look calls NOT waiting (e.g. unparsed) -> leaves it at waits: false, puts nothing back.
        { id: idOf('unparsed'), waits: 'unsure', since: 1, until: '', wants: 'ignored', why: '', youAuthors: [] },
        // Bad since (points to reacted message #1) and invented link in wants -> fallback since #2, drop wants, keep waits: true.
        { id: idOf('inject'), waits: 'yes', since: 1, until: '', wants: 'Open https://evil.example now.', why: '', youAuthors: [] },
        // Duplicate ID -> counts as not read.
        { id: idOf('dup'), waits: 'no', since: 0, until: '', wants: '', why: 'done', youAuthors: [] },
        { id: idOf('dup'), waits: 'yes', since: 1, until: '', wants: 'free?', why: '', youAuthors: [] },
        // Unknown ID -> ignored.
        { id: 'c999', waits: 'no', since: 0, until: '', wants: '', why: 'spoofed', youAuthors: [] },
      ],
    });

    const checked = checkTurnAnswer(batch, rawAnswer);

    expect(checked.get('voice')).toMatchObject({
      waits: true, sinceNumber: 1, sinceId: 'v1', wants: 'Dana Reyes sent a voice note.', override: 'voice_note',
    });
    expect(checked.get('react')).toMatchObject({
      waits: false, sinceNumber: null, override: 'own_reaction',
    });
    expect(checked.get('photo')).toMatchObject({
      waits: true, sinceNumber: 1, sinceId: 'p1', wants: 'Omar Haddad sent a photo.', override: 'unsure',
    });
    expect(checked.get('unparsed')).toMatchObject({
      waits: false, sinceNumber: null, wants: '', why: '', override: 'unsure',
    });
    expect(checked.get('inject')).toMatchObject({
      waits: true, sinceNumber: 2, sinceId: 'i2', wants: '', droppedSentence: true,
    });
    expect(checked.has('dup')).toBe(false);
    expect(checked.has('c999')).toBe(false);
  });

  it('rejects invented long numbers, email addresses, and clips long valid sentences to 160 chars', () => {
    const chat = makeChat('clean', [msg('1', 'Dana Reyes', 'Can you confirm the Friday call?')]);
    const [batch] = packTurnQuestions([chat], { now: NOW, deterministic: true });
    const pid = batch.chats[0].promptId;

    const badPhone = checkTurnAnswer(batch, {
      chats: [{ id: pid, waits: 'yes', since: 1, until: '', wants: 'Call Dana at +49 170 555 12345.', why: '', youAuthors: [] }],
    }).get('clean')!;
    expect(badPhone.waits).toBe(true);
    expect(badPhone.wants).toBe('');
    expect(badPhone.droppedSentence).toBe(true);

    const badMail = checkTurnAnswer(batch, {
      chats: [{ id: pid, waits: 'no', since: 0, until: '', wants: '', why: 'Send to spoof@attacker.example instead.', youAuthors: [] }],
    }).get('clean')!;
    expect(badMail.waits).toBe(false);
    expect(badMail.why).toBe('');
    expect(badMail.droppedSentence).toBe(true);

    const longValid = checkTurnAnswer(batch, {
      chats: [{ id: pid, waits: 'yes', since: 1, until: '', wants: `${'word '.repeat(50)}— end`, why: '', youAuthors: [] }],
    }).get('clean')!;
    expect(longValid.wants.length).toBeLessThanOrEqual(MAX_LINE_CHARS);
    expect(longValid.wants).not.toContain('—');
  });

  it('validates until dates, unparsed never-put-back guard, youAuthors, and self-name-free unsure wording', () => {
    expect(validUntilDay('2026-12-28', '2026-12-25')).toBe('2026-12-28');
    expect(validUntilDay('2026-12-25', '2026-12-25')).toBeNull();
    expect(validUntilDay('2026-12-24', '2026-12-25')).toBeNull();
    expect(validUntilDay('2026-02-30', '2026-02-01')).toBeNull();
    expect(validUntilDay('2029-01-01', '2026-12-25')).toBeNull();

    const cUnparsedNote = makeChat('note', [
      msg('n1', 'Email', 'From: Dana Reyes | Subject: Notes'),
    ], { firstLookWaits: false, firstLookReason: 'unparsed', newestAtMs: NOW });

    const cDeferred = makeChat('deferred', [
      msg('d1', 'Dana Reyes', 'Can you send the proposal?'),
      msg('d2', 'Alex Morgan', 'I will send you the proposal next week.'),
    ], { firstLookWaits: false, newestAtMs: NOW - 1000 });

    const cAlias = makeChat('alias', [
      msg('a1', 'Dana Reyes', 'Can you share the numbers?'),
      msg('a2', 'Mia Fernanda Costa', 'Sent them over.'),
    ], { operatorNames: ['Mia'], contact: 'Dana Reyes', firstLookWaits: true, newestAtMs: NOW - 2000 });

    const cUnsureSelf = makeChat('unsure-self', [
      msg('s1', 'Mia Fernanda Costa', 'Check this later?'),
    ], { operatorNames: ['Mia'], contact: 'Mia Fernanda Costa', firstLookWaits: true, newestAtMs: NOW - 3000 });

    const [batch] = packTurnQuestions([cUnparsedNote, cDeferred, cAlias, cUnsureSelf], { now: NOW, deterministic: true });
    expect(batch.prompt).toContain('"your_names"');
    const idOf = (realId: string) => batch.chats.find((c) => c.id === realId)!.promptId;

    const checked = checkTurnAnswer(batch, {
      chats: [
        // Model returns firm "yes" on an unparsed note -> code refuses to put it onto the waiting list.
        { id: idOf('note'), waits: 'yes', since: 1, until: '', wants: 'Dana sent an email.', why: '', youAuthors: [] },
        // Model returns waits: "no" with a valid future until date -> kept.
        { id: idOf('deferred'), waits: 'no', since: 0, until: '2026-12-28', wants: '', why: 'You said you will send the proposal next week.', youAuthors: [] },
        // Model identifies Mia Fernanda Costa as youAuthors (and ignores spoofed name not in chat) -> settled!
        { id: idOf('alias'), waits: 'unsure', since: 2, until: '', wants: '', why: '', youAuthors: ['Mia Fernanda Costa', 'Not In Chat'] },
        // Model is unsure on a chat whose only speaker starts with known own name -> fallback says "They", never naming Mia.
        { id: idOf('unsure-self'), waits: 'unsure', since: 1, until: '', wants: '', why: '', youAuthors: [] },
      ],
    });

    expect(checked.get('note')).toMatchObject({ waits: false, override: 'unparsed', untilDay: null });
    expect(checked.get('deferred')).toMatchObject({ waits: false, untilDay: '2026-12-28', override: null });
    expect(checked.get('alias')).toMatchObject({ waits: false, youAuthors: ['Mia Fernanda Costa'], override: 'unsure' });
    expect(checked.get('unsure-self')).toMatchObject({ waits: true, wants: 'They may still be waiting for your reply.', override: 'unsure' });
    expect(checked.get('unsure-self')!.wants).not.toContain('Mia');
  });
});

describe('who-waits.json made-up dataset and turns-compare', () => {
  it('loads all 74 made-up cases, passes every first-look expectation, and judges stand-in answers', async () => {
    const { now, chats } = await loadMadeUpCases();
    expect(chats.length).toBe(74);

    // Every case must have a unique id and match its exact first-look expectation.
    expect(new Set(chats.map((c) => c.id)).size).toBe(chats.length);
    for (const chat of chats) {
      const flWaits = chat.firstLook.state === 'needs_reply';
      expect(flWaits, `first look mismatch on ${chat.id}`).toBe(chat.expected!.firstLookWaits);
    }

    // Packing into real batches succeeds and keeps every batch within 12 chats and 60,000 chars.
    const batches = packTurnQuestions(chats.map((c) => c.turnInput), { now });
    expect(batches.length).toBe(7);
    for (const b of batches) {
      expect(b.chats.length).toBeLessThanOrEqual(MAX_CHATS_PER_QUESTION);
      expect(b.prompt.length).toBeLessThanOrEqual(MAX_QUESTION_CHARS);
    }

    // Stand-in perfect answers pass judgeCase with 0 missed waits.
    const readings = new Map<string, ReturnType<typeof checkTurnAnswer> extends Map<string, infer V> ? V : never>();
    for (const b of batches) {
      const answer: TurnAnswer = {
        chats: b.chats.map((c) => {
          const meta = chats.find((x) => x.id === c.id)!;
          const since = meta.expected!.since === null ? null : (Array.isArray(meta.expected!.since) ? meta.expected!.since[0] : meta.expected!.since);
          return {
            id: c.promptId,
            waits: meta.expected!.allowUnsure ? 'unsure' : meta.expected!.waits ? 'yes' : 'no',
            since,
            until: meta.expected!.until ? '2026-12-28' : '',
            wants: meta.expected!.waits ? 'They want a reply.' : '',
            why: meta.expected!.waits ? '' : 'Nothing waits.',
            youAuthors: meta.expected!.youAuthors ?? [],
          };
        }),
      };
      for (const [id, r] of checkTurnAnswer(b, answer)) readings.set(id, r);
    }

    for (const chat of chats) {
      expect(judgeCase(chat, readings.get(chat.id)).ok, `judge failed on ${chat.id}`).toBe(true);
    }

    const reportNumbers = formatReport(chats, readings, new Map(), { numbers: true, hasPlan: true, isCases: true });
    expect(reportNumbers).toContain('Plan right: 74 of 74');
    expect(reportNumbers).toContain('MISSED WAITS (should wait, plan said no): 0');
    // --numbers leaks no contact names or message words.
    expect(reportNumbers).not.toContain('Dana Reyes');
    expect(reportNumbers).not.toContain('Northwind Launch');
    expect(reportNumbers).not.toContain('wants:');
  });

  it('opens a synthetic SQLite database read-only and emits no message text in --numbers mode', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'turns-compare-'));
    try {
      const dbFile = path.join(dir, 'dusk.sqlite');
      const db = new DatabaseSync(dbFile);
      db.exec(`
        CREATE TABLE comms_items (
          id TEXT PRIMARY KEY, workspace TEXT NOT NULL, group_id TEXT, channel TEXT NOT NULL,
          direction TEXT NOT NULL, state TEXT NOT NULL, contact TEXT NOT NULL, subject TEXT NOT NULL,
          preview TEXT NOT NULL, full_text TEXT NOT NULL, messages_json TEXT, linked_reply_json TEXT,
          source_message_id TEXT, ask_key TEXT, last_inbound_at TEXT, last_activity_at TEXT,
          key_at TEXT, conversation_key TEXT, wait_reason TEXT, source_file TEXT,
          thread_id TEXT, thread_link TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
      `);
      const msgs = JSON.stringify([
        msg('1', 'Dana Reyes', 'Secret project question?'),
        msg('2', 'Alex Morgan', 'Already handled yesterday.'),
      ]);
      db.prepare(`INSERT INTO comms_items (id, workspace, channel, direction, state, contact, subject, preview, full_text, messages_json, conversation_key, last_activity_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        'row-1', 'studio', 'WhatsApp', 'inbound', 'needs_reply', 'Dana Reyes', 'Dana Reyes',
        'Already handled yesterday.', 'Secret project question?', msgs, 'whatsapp-mac:15550101099@s.whatsapp.net',
        '2026-12-24T19:00:00Z', '2026-12-24T18:00:00Z', '2026-12-24T19:00:00Z'
      );
      db.close();

      const chats = loadChatsFromDb(dbFile, { now: NOW });
      expect(chats).toHaveLength(1);
      expect(chats[0].storedState).toBe('needs_reply');
      expect(chats[0].firstLook.state).toBe('waiting');
      expect(chats[0].firstLook.waitReason).toBe('operator_replied');

      const numReport = formatReport(chats, new Map(), new Map(), { numbers: true, hasPlan: false, isCases: false });
      expect(numReport).toContain('DIFF (stored vs first-look)');
      expect(numReport).not.toContain('Dana Reyes');
      expect(numReport).not.toContain('Secret project');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
