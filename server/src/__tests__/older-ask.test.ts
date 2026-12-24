import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { checkLiveT3ThreadAskState, hashReplyText, type DispatchedReplyRecord, type ThreadReadingRules } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { olderOpenedAgain } from './fixtures/evaluated-thread.js';
import { t3Id } from './t3-id-shapes.js';

/*
 * Before an answer goes out, Dusk looks for the question in T3's history. It reads the newest 120 messages. For a
 * question that more of them followed it reads what lies further back, and then the newest ones once more.
 */

const ASK = 'Two themes fit.\n\nNEEDS YOU\nNeeds operator: Which theme for Copper?\nDefault: Use blue.';
const ANSWER = '[Re: Which theme for Copper?]\n\nUse red for Copper.';
/** The longest IDs that T3 gives a message. One query cannot name more than about 200 of them. */
const id = (name: string) => t3Id(name, 563);
/** How many messages fit in what is read first. */
const FIRST = 120;

const READER = `#!/usr/bin/env node
const { DatabaseSync } = require('node:sqlite');
const args = process.argv.slice(2);
const db = new DatabaseSync(require('node:path').join(__dirname, 'statev2.sqlite'), { readOnly: true });
const rows = db.prepare(args.at(-1)).all().slice(0, Number(args[args.indexOf('--max-rows') + 1]));
process.stdout.write(JSON.stringify(rows));
if (rows.length === 0) process.exitCode = 1;
`;

let dir: string;
let t3: DatabaseSync;
let config: RuntimeConfig;
let second: number;

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 20, 0, 0, seconds)).toISOString();
function say(name: string, role: 'user' | 'assistant', text: string, { runId = null as string | null, createdBy = role === 'user' ? 'user' : 'agent' } = {}) {
  second += 1;
  t3.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)')
    .run(id(name), 'thread-1', role, at(second), JSON.stringify({ text, createdBy, runId }));
}
const DONE = 'All set.\n\nDONE\nNeeds operator: none\nDefault: none';
const run = (name: string, status: string, payload = {}) =>
  t3.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_runs VALUES (?, 'thread-1', ?, NULL, ?)`).run(id(name), status, JSON.stringify(payload));
const cancelled = (type: string, name: string) =>
  t3.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES ('item-1', 'thread-1', ?, 'cancelled', ?)`).run(type, JSON.stringify({ messageId: id(name) }));
/** The agent goes on with what does not need the answer, woken each time by another one. */
let page = 0;
const goesOn = (messages: number) => {
  t3.exec('BEGIN');
  for (let i = 0; i < messages; i++) say(`page-${page += 1}`, 'assistant', `Page ${page} is fine.`, { runId: id(`run-${page}`) });
  t3.exec('COMMIT');
};
const look = (askId = id('ask'), sent?: DispatchedReplyRecord[], reading?: ThreadReadingRules) =>
  checkLiveT3ThreadAskState(config, 'thread-1', askId, sent, reading);
const settles = () => t3.exec(`UPDATE orchestration_v2_projection_threads SET payload_json = '{"createdBy":"user","settledOverride":"settled"}'`);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'older-ask-'));
  fs.writeFileSync(path.join(dir, 't3-history'), READER, { mode: 0o755 });
  t3 = new DatabaseSync(path.join(dir, 'statev2.sqlite'));
  t3.exec(`
    PRAGMA synchronous = OFF;
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT, type TEXT, status TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT, completed_at TEXT, payload_json TEXT);
    INSERT INTO orchestration_v2_projection_threads VALUES ('thread-1', 'Themes', NULL, NULL, '{"createdBy":"user"}');
  `);
  config = { ...loadConfig(), t3HistoryBin: path.join(dir, 't3-history'), t3DataDir: dir };
  second = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  t3.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('An answer to an older question', () => {
  it('goes out when its agent only went on, whatever ID the question has', async () => {
    say('ask', 'assistant', ASK);
    goesOn(FIRST + 80);
    expect((await look()).status).toBe('open');
    t3.prepare('UPDATE orchestration_v2_projection_messages SET message_id = ? WHERE message_id = ?').run('q'.repeat(1_500), id('ask'));
    expect((await look('q'.repeat(1_500))).status).toBe('open');
  });

  it.each<[string, string, () => void]>([
    ['nothing came', 'open', () => {}],
    ['a person answered', 'closed', () => say('answer', 'user', ANSWER)],
    ['a person answered and took it back', 'open', () => {
      say('answer', 'user', ANSWER);
      cancelled('user_message', 'answer');
    }],
    ['the run of the answer was rolled back', 'open', () => {
      say('answer', 'user', ANSWER, { runId: id('run') });
      run('run', 'rolled_back');
    }],
    ['its agent is done', 'closed', () => say('done', 'assistant', DONE)],
    ['its agent was done in a message that was taken back', 'open', () => {
      say('done', 'assistant', DONE);
      cancelled('assistant_message', 'done');
    }],
    ['its agent was done in a run that was rolled back', 'open', () => {
      say('done', 'assistant', DONE, { runId: id('run') });
      run('run', 'rolled_back');
    }],
  ])('counts for the same as one to a new question when %s', async (_what, status, happens) => {
    say('ask', 'assistant', ASK);
    goesOn(FIRST / 2);
    happens();
    expect((await look()).status).toBe(status);
    goesOn(FIRST + 20);
    expect((await look()).status).toBe(status);
  });

  /** This happens at the last moment before Dusk looks at the thread and its newest messages once more. */
  function meanwhile(happens: () => void) {
    const reader = vi.mocked(history.runReader);
    const read = reader.getMockImplementation()!;
    let looks = 0;
    reader.mockImplementation((...asked) => {
      if (asked[1].at(-1)!.includes('FROM orchestration_v2_projection_threads') && (looks += 1) === 2) happens();
      return read(...asked);
    });
  }
  const rewrite = (name: string, text: string) =>
    t3.prepare(`UPDATE orchestration_v2_projection_messages SET payload_json = json_set(payload_json, '$.text', ?) WHERE message_id = ?`).run(text, id(name));

  it.each<[string, string, () => void]>([
    ['a person answers in T3', 'closed', () => say('answer', 'user', ANSWER)],
    ['its agent is done', 'closed', () => say('done', 'assistant', DONE)],
    ['its agent ends the message that it was writing', 'closed', () => rewrite(`page-${page}`, DONE)],
    ['its agent takes the question back', 'closed', () => say('back', 'assistant', 'The previous question is cancelled. Ignore my previous question.')],
    ['a person goes back to before the question', 'closed', () => run('ask-run', 'rolled_back')],
    ['the question is deleted', 'closed', () => t3.prepare(`UPDATE orchestration_v2_projection_messages
      SET payload_json = json_set(payload_json, '$.deletedAt', ?) WHERE message_id = ?`).run(at(second), id('ask'))],
    ['the question goes, and all else with it', 'closed', () => t3.exec('DELETE FROM orchestration_v2_projection_messages')],
    ['a person closes the thread', 'closed', settles],
    ['its agent goes on', 'open', () => goesOn(3)],
    ['a helper reports to its agent', 'open', () => say('report', 'user', 'The pages are read.', { createdBy: 'agent' })],
    ['more comes than Dusk reads at once', 'unavailable', () => goesOn(FIRST + 1)],
  ])('is judged by the last word when %s while Dusk looks', async (_what, status, happens) => {
    run('ask-run', 'completed');
    say('ask', 'assistant', ASK, { runId: id('ask-run') });
    goesOn(FIRST + 20);
    meanwhile(happens);
    expect((await look()).status).toBe(status);
  });

  it('goes out when the answer in T3 is taken back while Dusk looks', async () => {
    say('ask', 'assistant', ASK);
    say('answer', 'user', ANSWER);
    run('run', 'completed', { userMessageId: id('answer') });
    goesOn(FIRST + 20);
    say('last', 'assistant', 'I use red now.', { runId: id('run') });
    expect((await look()).status).toBe('closed');
    meanwhile(() => run('run', 'rolled_back', { userMessageId: id('answer') }));
    expect((await look()).status).toBe('open');
  });

  it('is held back when an answer that waited in T3 goes to the agent while Dusk looks', async () => {
    say('ask', 'assistant', ASK);
    say('answer', 'user', ANSWER);
    run('run', 'queued', { userMessageId: id('answer') });
    goesOn(FIRST + 20);
    expect((await look()).status).toBe('open');
    meanwhile(() => run('run', 'running', { userMessageId: id('answer'), startedAt: at(second) }));
    expect((await look()).status).toBe('closed');
  });

  it('goes out when what a person wrote after it was about the question before it, which they had opened again', async () => {
    const ICON = 'NEEDS YOU\nNeeds operator: Which icon for the shop?\nDefault: Use the leaf.';
    say('icon', 'assistant', ICON);
    say('ask', 'assistant', ASK);
    const cardMarks = olderOpenedAgain('thread-1', [['icon', ICON], ['ask', ASK]].map(([name, text], i) =>
      ({ message_id: id(name), role: 'assistant', created_by: 'agent', created_at: at(second - 1 + i), text })));
    say('answer', 'user', 'Use the leaf icon for the shop.');
    goesOn(FIRST / 2);
    expect((await look(undefined, undefined, { cardMarks })).status).toBe('open');
    goesOn(FIRST);
    expect((await look(undefined, undefined, { cardMarks })).status).toBe('open');
  });

  it('goes out when the reader masks the IDs in T3', async () => {
    const reader = vi.mocked(history.runReader);
    const read = reader.getMockImplementation()!;
    reader.mockImplementation(async (...asked) => {
      const answer = await read(...asked);
      return { ...answer, stdout: answer.stdout.replace(/"native-item:[^"]*"/g, '"[masked:high-entropy]"') };
    });
    say('ask', 'assistant', ASK);
    // A card can also have come from the reader, and then it knows no other ID.
    for (const known of [id('ask'), '[masked:high-entropy]']) expect((await look(known)).status).toBe('open');
    goesOn(FIRST + 20);
    expect((await look()).status).toBe('open');
    say('answer', 'user', ANSWER);
    goesOn(FIRST + 20);
    expect((await look()).status).toBe('closed');
  });

  it('still goes out when Dusk answered another question and its agent is done with that one', async () => {
    const words = '[Re: Which icon for Copper?]\n\nTake the leaf.';
    const sent = (seconds: number): DispatchedReplyRecord => ({
      cardId: 'card-icon', messageHash: hashReplyText(words), messageId: null, createdAtMs: Date.parse(at(seconds)),
    });
    second = 200;
    say('ask', 'assistant', ASK);
    goesOn(FIRST + 20);
    const answeredAt = second;
    say('icon', 'user', words, { createdBy: 'agent' });
    say('done', 'assistant', DONE);
    // Both are among the newest messages, and then further back.
    expect((await look(id('ask'), [sent(answeredAt)])).status).toBe('open');
    goesOn(FIRST + 20);
    expect((await look(id('ask'), [sent(answeredAt)])).status).toBe('open');
    // The same words went out earlier too, before the messages that Dusk looks at.
    expect((await look(id('ask'), [sent(0), sent(answeredAt)])).status).toBe('open');
  });

  it('is held back, to be tried again, when any of the reads for it fails', async () => {
    say('ask', 'assistant', ASK);
    goesOn(FIRST);
    const reader = vi.mocked(history.runReader);
    const read = reader.getMockImplementation()!;
    let [reads, fails] = [0, 0];
    reader.mockImplementation(async (...asked) =>
      ((reads += 1) === fails ? { code: 2, stdout: '', stderr: 'database is locked', failure: null } : read(...asked)));
    expect((await look()).status).toBe('open');
    const all = reads;
    expect(all).toBeGreaterThan(6);
    for (fails = 1; fails <= all; fails++) {
      reads = 0;
      expect((await look()).status, `read ${fails} of ${all}`).toBe('unavailable');
    }
  });
});
