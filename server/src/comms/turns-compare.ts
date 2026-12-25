/**
 * Compares what Dusk stores today, what the exact first look says, and what a plan reads about
 * whose turn each Comms conversation is.
 *
 * Against a read-only copy of a Dusk SQLite database:
 *   npx tsx src/comms/turns-compare.ts --db <copy> [--plan claudeAgent --model claude-sonnet-5-5] [--effort low] [--most 40] [--out file] [--numbers]
 *
 * Against the made-up test set (`src/comms/__tests__/who-waits.json`):
 *   npx tsx src/comms/turns-compare.ts --cases [filter ...] [--plan claudeAgent --model claude-sonnet-5-5] [--effort low] [--most 60] [--out file] [--numbers]
 *
 * Without `--plan` it makes no model calls. `--numbers` prints counts and metrics only, never a
 * message word or contact name. `--words` prints the exact prompts and exits. `--out <file>` writes
 * with mode 0600.
 */

import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { normalizeChannelGroup, readCommsRow } from '@dusk/shared/comms-people';
import { firstLookOfStoredItem } from '../collectors/comms.js';
import { runStructuredLlm } from '../services/automation-llm.js';
import type { CommsItem, CommsWaitReason, RuntimeConfig } from '../types.js';
import type { FirstLookMessage, FirstLookResult } from './first-look.js';
import { MAX_AGE_DAYS, packTurnQuestions, type TurnChatInput, type TurnInputMessage, type TurnQuestionBatch } from './turn-question.js';
import { checkTurnAnswer, type CheckedTurnReading } from './turn-reading.js';

export interface MadeUpCase {
  id: string;
  category: string;
  note: string;
  channel: string;
  conversationKey?: string;
  isGroup: boolean;
  contact: string;
  subject: string | null;
  messages: TurnInputMessage[];
  expect: {
    firstLookWaits: boolean;
    waits: boolean;
    since: number | number[] | null;
    allowUnsure?: boolean;
    /** When true, expects a valid future YYYY-MM-DD `until` date; when string, expects that exact date. */
    until?: boolean | string;
    /** Author name(s) that the plan should recognize as the person under another spelling. */
    youAuthors?: string[];
  };
}

export interface MadeUpDataset {
  referenceNow: string;
  operatorNames: string[];
  teamMemberNames: string[];
  cases: MadeUpCase[];
}

export interface CompareChat {
  id: string;
  workspace: string;
  channel: string;
  isGroup: boolean;
  contact: string;
  subject: string | null;
  storedState: string;
  storedReason: string | null;
  firstLook: FirstLookResult;
  turnInput: TurnChatInput;
  /** Present for `--cases` / `--file` runs. */
  expected?: MadeUpCase['expect'];
  note?: string;
  category?: string;
}

const DEFAULT_CASES_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '__tests__/who-waits.json');
const AGE_CUTOFF_MS = MAX_AGE_DAYS * 24 * 60 * 60_000;

const parseTime = (at: string | null | undefined): number => {
  const value = Date.parse(at ?? '');
  return Number.isFinite(value) ? value : 0;
};

function rowToCommsReadOnly(r: Record<string, unknown>): CommsItem {
  let messages: CommsItem['messages'] = [];
  try {
    const raw = JSON.parse(String(r.messages_json || '[]'));
    if (Array.isArray(raw)) messages = raw;
  } catch {
    messages = [];
  }
  let linkedReply: CommsItem['linkedReply'] | undefined;
  try {
    if (r.linked_reply_json) linkedReply = JSON.parse(String(r.linked_reply_json));
  } catch {
    linkedReply = undefined;
  }
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    groupId: r.group_id ? String(r.group_id) : null,
    channel: String(r.channel),
    direction: r.direction as CommsItem['direction'],
    state: r.state as CommsItem['state'],
    contact: String(r.contact),
    subject: String(r.subject),
    preview: String(r.preview),
    fullText: String(r.full_text),
    messages,
    ...(linkedReply ? { linkedReply } : {}),
    sourceMessageId: r.source_message_id ? String(r.source_message_id) : null,
    ...(r.ask_key ? { askKey: String(r.ask_key) } : {}),
    lastInboundAt: r.last_inbound_at ? String(r.last_inbound_at) : null,
    lastActivityAt: r.last_activity_at ? String(r.last_activity_at) : null,
    ...(r.key_at ? { keyAt: String(r.key_at) } : {}),
    conversationKey: r.conversation_key ? String(r.conversation_key) : null,
    waitReason: r.wait_reason ? (String(r.wait_reason) as CommsWaitReason) : null,
    sourceFile: r.source_file ? String(r.source_file) : null,
    threadId: r.thread_id ? String(r.thread_id) : null,
    threadLink: r.thread_link ? String(r.thread_link) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** Reads known operator names saved in `kv_meta` by `comms/me.ts`, if present. */
function readKnownOwnNames(db: DatabaseSync): string[] {
  const names = new Set<string>();
  try {
    const marked = db.prepare("SELECT value FROM kv_meta WHERE key = 'comms_marked_for'").get() as { value?: string } | undefined;
    if (marked?.value) {
      const parsed = JSON.parse(marked.value) as unknown[];
      if (Array.isArray(parsed)) {
        if (Array.isArray(parsed[1])) {
          for (const n of parsed[1]) if (typeof n === 'string' && n.trim()) names.add(n.trim());
        }
        const me = parsed[3] as { names?: unknown[]; said?: Record<string, { name?: string; mine?: boolean }> } | undefined;
        if (Array.isArray(me?.names)) {
          for (const n of me.names) if (typeof n === 'string' && n.trim()) names.add(n.trim());
        }
        if (me?.said && typeof me.said === 'object') {
          for (const entry of Object.values(me.said)) {
            if (entry?.mine === true && typeof entry.name === 'string' && entry.name.trim()) names.add(entry.name.trim());
          }
        }
      }
    }
    const saidRow = db.prepare("SELECT value FROM kv_meta WHERE key = 'comms_my_names'").get() as { value?: string } | undefined;
    if (saidRow?.value) {
      const said = JSON.parse(saidRow.value) as Record<string, { name?: string; mine?: boolean }>;
      for (const entry of Object.values(said ?? {})) {
        if (entry?.mine === true && typeof entry.name === 'string' && entry.name.trim()) names.add(entry.name.trim());
      }
    }
  } catch {
    // Older DB without kv_meta or unreadable entry: fall back to CLI flags.
  }
  return [...names];
}

/** Loads chats from the last 30 days out of a read-only SQLite database copy. */
export function loadChatsFromDb(
  dbPath: string,
  opts: { now?: number; operatorNames?: string[]; teamMemberNames?: string[] } = {}
): CompareChat[] {
  const now = opts.now ?? Date.now();
  const cutoff = now - AGE_CUTOFF_MS;
  const team = opts.teamMemberNames ?? [];

  const db = new DatabaseSync(dbPath, { readOnly: true });
  let items: CommsItem[];
  let dbOperatorNames: string[];
  try {
    const rows = db.prepare('SELECT * FROM comms_items').all() as Record<string, unknown>[];
    items = rows.map(rowToCommsReadOnly);
    dbOperatorNames = readKnownOwnNames(db);
  } finally {
    db.close();
  }
  const operatorNames = [...new Set([...dbOperatorNames, ...(opts.operatorNames ?? [])])];

  // Group eligible chat rows by (workspace, chatKey), matching `readCommsRow`.
  const groups = new Map<string, { workspace: string; chatKey: string; isGroup: boolean; rows: { item: CommsItem; time: number; subject: string | null }[] }>();
  for (const item of items) {
    if (item.direction === 'outbound_draft') continue;
    if (item.state === 'archived') continue;
    const row = readCommsRow(item);
    if (row.kind !== 'chat') continue;
    if (item.waitReason === 'automated' || item.waitReason === 'call' || item.waitReason === 'archive_backfill') continue;
    const time = Math.max(
      parseTime(item.lastActivityAt),
      parseTime(item.lastInboundAt),
      parseTime(item.messages?.at(-1)?.sentAt),
      parseTime(item.updatedAt)
    );
    if (time < cutoff) continue;
    const key = `${item.workspace}\n${row.chatKey}`;
    const entry = groups.get(key) ?? { workspace: item.workspace, chatKey: row.chatKey, isGroup: row.group !== null, rows: [] };
    entry.rows.push({ item, time, subject: row.conversation?.subject ?? null });
    groups.set(key, entry);
  }

  const chats: CompareChat[] = [];
  for (const { workspace, chatKey, isGroup, rows } of groups.values()) {
    rows.sort((a, b) => a.time - b.time);
    const newest = rows[rows.length - 1];
    const seenMsg = new Set<string>();
    const messages: TurnInputMessage[] = [];
    for (const { item } of rows) {
      for (const m of (item.messages ?? []) as FirstLookMessage[]) {
        const dedupeKey = m.id ? `${m.id}|${m.sentAt ?? ''}` : `${m.sender}|${m.sentAt ?? ''}|${m.text}`;
        if (seenMsg.has(dedupeKey)) continue;
        seenMsg.add(dedupeKey);
        messages.push({ ...m, itemId: item.id });
      }
      if (item.linkedReply?.answer) {
        messages.push({
          id: `linked-answer:${item.id}`,
          sender: '',
          isOperator: true,
          sentAt: item.linkedReply.answer.at,
          text: item.linkedReply.answer.text,
          itemId: item.id,
        });
      }
    }
    messages.sort((a, b) => parseTime(a.sentAt) - parseTime(b.sentAt));
    if (messages.length === 0) continue;

    const mergedItem: CommsItem = { ...newest.item, messages };
    const firstLook = firstLookOfStoredItem(mergedItem, operatorNames, team);
    const anyWaiting = rows.some(({ item }) => item.state === 'needs_reply');
    const storedState = anyWaiting ? 'needs_reply' : newest.item.state;
    const storedReason = anyWaiting ? null : (newest.item.waitReason ?? null);
    const channelGroup = normalizeChannelGroup(newest.item.channel);
    const subject = channelGroup === 'Email' || channelGroup === 'Missive' ? (newest.subject ?? newest.item.subject) : null;

    chats.push({
      id: `${workspace}:${chatKey}`,
      workspace,
      channel: newest.item.channel,
      isGroup,
      contact: newest.item.contact,
      subject,
      storedState,
      storedReason,
      firstLook,
      turnInput: {
        id: `${workspace}:${chatKey}`,
        channel: newest.item.channel,
        isGroup,
        contact: newest.item.contact,
        subject,
        messages,
        team,
        operatorNames,
        newestAtMs: newest.time,
        firstLookOpenIds: firstLook.open.map((m) => m.id).filter(Boolean),
        firstLookWaits: firstLook.state === 'needs_reply',
        firstLookReason: firstLook.waitReason,
      },
    });
  }

  chats.sort((a, b) => b.turnInput.newestAtMs - a.turnInput.newestAtMs);
  return chats;
}

/** Loads made-up cases from JSON (`who-waits.json`). */
export async function loadMadeUpCases(filePath = DEFAULT_CASES_PATH, filters: string[] = []): Promise<{ now: number; chats: CompareChat[] }> {
  const dataset = JSON.parse(await readFile(filePath, 'utf8')) as MadeUpDataset;
  const now = parseTime(dataset.referenceNow) || Date.now();
  const filtered = filters.length === 0
    ? dataset.cases
    : dataset.cases.filter((c) => filters.some((f) => c.id.includes(f) || c.category === f));
  const chats: CompareChat[] = filtered.map((c) => {
    const newestAtMs = Math.max(...c.messages.map((m) => parseTime(m.sentAt)), now - 60_000);
    const syntheticItem: CommsItem = {
      id: c.id,
      workspace: 'synthetic',
      channel: c.channel,
      direction: 'inbound',
      state: 'needs_reply',
      contact: c.contact,
      subject: c.subject ?? c.contact,
      preview: c.messages.at(-1)?.text ?? '',
      fullText: c.messages.map((m) => `${m.sender}: ${m.text}`).join('\n'),
      messages: c.messages,
      conversationKey: c.conversationKey ?? `${c.channel.toLowerCase()}:${c.id}`,
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: c.messages[0]?.sentAt ?? dataset.referenceNow,
      updatedAt: c.messages.at(-1)?.sentAt ?? dataset.referenceNow,
      lastActivityAt: c.messages.at(-1)?.sentAt ?? dataset.referenceNow,
    };
    const firstLook = firstLookOfStoredItem(syntheticItem, dataset.operatorNames, dataset.teamMemberNames);
    return {
      id: c.id,
      workspace: 'synthetic',
      channel: c.channel,
      isGroup: c.isGroup,
      contact: c.contact,
      subject: c.subject,
      storedState: c.expect.waits ? 'expect:waits' : 'expect:no',
      storedReason: c.expect.since === null ? null : `since #${Array.isArray(c.expect.since) ? c.expect.since.join('/') : c.expect.since}`,
      firstLook,
      turnInput: {
        id: c.id,
        channel: c.channel,
        isGroup: c.isGroup,
        contact: c.contact,
        subject: c.subject,
        messages: c.messages,
        team: dataset.teamMemberNames,
        operatorNames: dataset.operatorNames,
        newestAtMs,
        firstLookOpenIds: firstLook.open.map((m) => m.id).filter(Boolean),
        firstLookWaits: firstLook.state === 'needs_reply',
        firstLookReason: firstLook.waitReason,
      },
      expected: c.expect,
      note: c.note,
      category: c.category,
    };
  });
  return { now, chats };
}

export interface CaseJudgement {
  ok: boolean;
  missedWait: boolean;
  falseWait: boolean;
  wrongSince: boolean;
  notRead: boolean;
  reasons: string[];
}

export function judgeCase(chat: CompareChat, reading: CheckedTurnReading | undefined): CaseJudgement {
  const expect = chat.expected!;
  if (!reading) {
    return { ok: false, missedWait: expect.waits, falseWait: false, wrongSince: false, notRead: true, reasons: ['NOT READ'] };
  }
  const reasons: string[] = [];
  const missedWait = expect.waits && !reading.waits;
  const falseWait = !expect.waits && reading.waits;
  if (missedWait) reasons.push('MISSED WAIT: should wait, plan said no');
  if (falseWait) reasons.push(`FALSE WAIT: should not wait, plan said ${reading.rawWaits}`);
  let wrongSince = false;
  if (expect.waits && reading.waits && expect.since !== null) {
    const allowed = Array.isArray(expect.since) ? expect.since : [expect.since];
    if (reading.sinceNumber === null || !allowed.includes(reading.sinceNumber)) {
      wrongSince = true;
      reasons.push(`wrong since: got #${reading.sinceNumber ?? 'none'}, expected #${allowed.join('/')}`);
    }
  }
  if (expect.until !== undefined && !reading.waits) {
    if (expect.until === true && !reading.untilDay) {
      reasons.push('missing until date');
    } else if (typeof expect.until === 'string' && reading.untilDay !== expect.until) {
      reasons.push(`wrong until: got ${reading.untilDay ?? 'none'}, expected ${expect.until}`);
    }
  }
  if (expect.youAuthors && expect.youAuthors.length > 0) {
    for (const expectedName of expect.youAuthors) {
      if (!reading.youAuthors.includes(expectedName)) {
        reasons.push(`missed youAuthor: ${expectedName}`);
      }
    }
  }
  return { ok: reasons.length === 0, missedWait, falseWait, wrongSince, notRead: false, reasons };
}

function firstLookLabel(fl: FirstLookResult): string {
  if (fl.state === 'needs_reply') return 'needs_reply';
  if (fl.settledBy === 'reaction') return 'waiting (operator_reacted)';
  return `waiting (${fl.waitReason ?? 'none'})`;
}

function percentile(sorted: number[], share: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)];
}

export function formatReport(
  chats: readonly CompareChat[],
  readings: ReadonlyMap<string, CheckedTurnReading>,
  batchTiming: ReadonlyMap<string, { seconds: number; promptChars: number; error?: string }>,
  opts: { numbers: boolean; hasPlan: boolean; planLabel?: string; isCases: boolean; answers?: ReadonlyMap<string, unknown> }
): string {
  const lines: string[] = [];
  let storedWaits = 0;
  let flWaits = 0;
  let flRight = 0;
  let planWaits = 0;
  let planNo = 0;
  let planUnsureOrGuarded = 0;
  let clearedByPlan = 0;
  let putBackByPlan = 0;
  let droppedSentences = 0;
  let notRead = 0;

  let casesRight = 0;
  let missedWaits = 0;
  let falseWaits = 0;
  let wrongSince = 0;

  for (let idx = 0; idx < chats.length; idx += 1) {
    const chat = chats[idx];
    const flIsWait = chat.firstLook.state === 'needs_reply';
    if (flIsWait) flWaits += 1;
    if (chat.storedState === 'needs_reply') storedWaits += 1;
    if (chat.expected && flIsWait === chat.expected.firstLookWaits) flRight += 1;

    const reading = readings.get(chat.id);
    const timing = batchTiming.get(chat.id);
    const storedDesc = chat.storedReason ? `${chat.storedState} (${chat.storedReason})` : chat.storedState;
    const flDesc = firstLookLabel(chat.firstLook);

    let mark = '';
    if (opts.hasPlan) {
      if (!reading) {
        notRead += 1;
        mark = timing?.error ? `NO ANSWER (${timing.error})` : 'NOT READ';
      } else {
        if (reading.waits) planWaits += 1;
        else planNo += 1;
        if (reading.override) planUnsureOrGuarded += 1;
        if (reading.droppedSentence) droppedSentences += 1;
        if (flIsWait && !reading.waits) clearedByPlan += 1;
        if (!flIsWait && reading.waits) putBackByPlan += 1;

        if (opts.isCases && chat.expected) {
          const j = judgeCase(chat, reading);
          if (j.ok) casesRight += 1;
          if (j.missedWait) missedWaits += 1;
          if (j.falseWait) falseWaits += 1;
          if (j.wrongSince) wrongSince += 1;
          mark = j.ok ? 'RIGHT' : `WRONG: ${j.reasons.join('; ')}`;
        } else {
          const storedWait = chat.storedState === 'needs_reply';
          if (flIsWait && !reading.waits) mark = 'CLEARED';
          else if (!flIsWait && reading.waits) mark = 'PUT BACK';
          else if (storedWait !== reading.waits) mark = storedWait ? 'DIFF (stored waited -> no)' : 'DIFF (stored no -> waits)';
          else mark = 'SAME';
        }
      }
    } else if (opts.isCases && chat.expected) {
      mark = flIsWait === chat.expected.firstLookWaits ? 'FL_OK' : `FL_MISMATCH (expected ${chat.expected.firstLookWaits ? 'needs_reply' : 'waiting'})`;
    } else {
      const storedWait = chat.storedState === 'needs_reply';
      mark = storedWait !== flIsWait ? 'DIFF (stored vs first-look)' : 'SAME';
    }

    const head = opts.numbers
      ? `#${idx + 1} [${chat.channel}${chat.isGroup ? '/group' : ''}, ${chat.turnInput.messages.length} msgs]`
      : `#${idx + 1} ${opts.isCases ? chat.id : `${chat.contact}${chat.subject ? ` — ${chat.subject}` : ''}`} [${chat.channel}${chat.isGroup ? '/group' : ''}, ${chat.turnInput.messages.length} msgs]`;

    const sec = timing ? ` ${timing.seconds.toFixed(1)}s` : '';
    const planSummary = !opts.hasPlan
      ? ''
      : !reading
        ? ` | plan: none`
        : ` | plan: ${reading.waits ? 'waits' : 'no'} (raw=${reading.rawWaits}${reading.override ? `, guard=${reading.override}` : ''}${reading.sinceNumber ? `, since=#${reading.sinceNumber}` : ''}${reading.untilDay ? `, until=${reading.untilDay}` : ''}${reading.youAuthors.length ? `, youAuthors=${opts.numbers ? reading.youAuthors.length : reading.youAuthors.join(',')}` : ''}${reading.droppedSentence ? ', dropped-text' : ''})`;

    lines.push(`${head}${sec} | ${mark}`);
    lines.push(`  stored: ${storedDesc} | first-look: ${flDesc}${planSummary}`);
    if (!opts.numbers && reading) {
      if (reading.wants) lines.push(`  wants: ${reading.wants}`);
      if (reading.why) lines.push(`  why: ${reading.why}`);
    }
    if (!opts.numbers && opts.answers?.has(chat.id)) {
      lines.push(`  raw: ${JSON.stringify(opts.answers.get(chat.id))}`);
    }
  }

  const uniqueTimings = [...new Set([...batchTiming.values()].map((t) => t.seconds))].sort((a, b) => a - b);
  lines.push('');
  lines.push('=== SUMMARY ===');
  lines.push(`Chats: ${chats.length}${opts.planLabel ? ` | Plan: ${opts.planLabel}` : ' | Plan: none (dry run)'}`);
  if (opts.isCases) {
    lines.push(`First look right on its own rules: ${flRight} of ${chats.length}`);
    if (opts.hasPlan) {
      lines.push(`Plan right: ${casesRight} of ${chats.length}`);
      lines.push(`MISSED WAITS (should wait, plan said no): ${missedWaits}`);
      lines.push(`False waits (should not wait, plan said waits): ${falseWaits}`);
      lines.push(`Wrong since: ${wrongSince}`);
      lines.push(`Dropped sentences: ${droppedSentences} | Not read: ${notRead} | Guarded/unsure: ${planUnsureOrGuarded}`);
    }
  } else {
    lines.push(`Stored waiting: ${storedWaits} | First-look waiting: ${flWaits}${opts.hasPlan ? ` | Plan waiting: ${planWaits} (no: ${planNo}, not read: ${notRead})` : ''}`);
    if (opts.hasPlan) {
      lines.push(`Cleared by plan (first-look waited -> no): ${clearedByPlan} | Put back by plan (first-look no -> waits): ${putBackByPlan}`);
      lines.push(`Guarded/unsure: ${planUnsureOrGuarded} | Dropped sentences: ${droppedSentences}`);
    }
  }
  if (uniqueTimings.length > 0) {
    lines.push(`Batch seconds: median ${percentile(uniqueTimings, 0.5).toFixed(1)}s, p90 ${percentile(uniqueTimings, 0.9).toFixed(1)}s, slowest ${uniqueTimings[uniqueTimings.length - 1].toFixed(1)}s`);
  }
  return `${lines.join('\n')}\n`;
}

async function runCli() {
  const { values: given, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      cases: { type: 'boolean' },
      file: { type: 'string' },
      plan: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string', default: 'low' },
      t3: { type: 'string' },
      most: { type: 'string' },
      out: { type: 'string' },
      numbers: { type: 'boolean' },
      words: { type: 'boolean' },
      answers: { type: 'boolean' },
      together: { type: 'string', default: '2' },
      operator: { type: 'string' },
      team: { type: 'string' },
    },
  });

  if (!given.db && !given.cases && !given.file) {
    console.error(
      'Usage:\n' +
      '  npx tsx src/comms/turns-compare.ts --db <copy> [--plan <id> --model <model>] [--effort low] [--most 40] [--out <file>] [--numbers]\n' +
      '  npx tsx src/comms/turns-compare.ts --cases [filter ...] [--plan <id> --model <model>] [--effort low] [--most 60] [--out <file>] [--numbers]'
    );
    process.exit(2);
  }
  if ((given.plan && !given.model) || (!given.plan && given.model)) {
    console.error('Pass both --plan <id> and --model <model>, or neither.');
    process.exit(2);
  }

  const isCases = Boolean(given.cases || given.file);
  const operatorNames = given.operator ? given.operator.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const teamMemberNames = given.team ? given.team.split(',').map((s) => s.trim()).filter(Boolean) : [];

  const loaded = isCases
    ? await loadMadeUpCases(given.file ?? DEFAULT_CASES_PATH, positionals)
    : { now: Date.now(), chats: loadChatsFromDb(given.db!, { operatorNames, teamMemberNames }) };

  const most = given.most ? Math.max(1, Number(given.most)) : loaded.chats.length;
  const chats = loaded.chats.slice(0, most);

  // Pack per workspace (newest first) using the exact production packer.
  const byWorkspace = new Map<string, CompareChat[]>();
  for (const chat of chats) {
    const list = byWorkspace.get(chat.workspace) ?? [];
    list.push(chat);
    byWorkspace.set(chat.workspace, list);
  }
  const batches: TurnQuestionBatch[] = [];
  for (const wsChats of byWorkspace.values()) {
    batches.push(...packTurnQuestions(wsChats.map((c) => c.turnInput), { now: loaded.now }));
  }

  if (given.words) {
    const text = batches.map((b, i) => `===== Batch ${i + 1} (${b.chats.length} chats, ${b.prompt.length} chars)\n${b.prompt}\n`).join('\n');
    if (given.out) writeFileSync(given.out, text, { mode: 0o600 });
    else process.stdout.write(text);
    return;
  }

  const readings = new Map<string, CheckedTurnReading>();
  const batchTiming = new Map<string, { seconds: number; promptChars: number; error?: string }>();
  const rawAnswers = new Map<string, unknown>();

  if (given.plan && given.model) {
    const config = {
      t3DataDir: given.t3 ?? process.env.T3_DATA_DIR ?? path.join(homedir(), '.t3', 'userdata'),
    } as RuntimeConfig;
    const plan = { provider: given.plan, model: given.model, effort: given.effort || null };
    const queue = [...batches.entries()];
    const workers = Math.max(1, Number(given.together));
    await Promise.all(Array.from({ length: workers }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const [batchIdx, batch] = item;
        const from = performance.now();
        const res = await runStructuredLlm(config, plan, batch.prompt, batch.schema, batch.validator);
        const seconds = (performance.now() - from) / 1000;
        console.error(`Batch ${batchIdx + 1}/${batches.length} (${batch.chats.length} chats): ${seconds.toFixed(1)}s ${res.ok ? 'ok' : `ERR: ${res.error}`}`);
        for (const c of batch.chats) {
          batchTiming.set(c.id, { seconds, promptChars: batch.prompt.length, ...(res.ok ? {} : { error: res.error }) });
        }
        if (res.ok) {
          const checked = checkTurnAnswer(batch, res.data);
          for (const [id, reading] of checked) readings.set(id, reading);
          if (given.answers) {
            for (const entry of res.data.chats) {
              const target = batch.byPromptId.get(entry.id);
              if (target) rawAnswers.set(target.id, entry);
            }
          }
        }
      }
    }));
  }

  const report = formatReport(chats, readings, batchTiming, {
    numbers: Boolean(given.numbers),
    hasPlan: Boolean(given.plan && given.model),
    planLabel: given.plan && given.model ? `${given.plan} / ${given.model}${given.effort ? ` (${given.effort})` : ''}` : undefined,
    isCases,
    answers: given.answers ? rawAnswers : undefined,
  });

  if (given.out) writeFileSync(given.out, report, { mode: 0o600 });
  else process.stdout.write(report);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  await runCli().catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
