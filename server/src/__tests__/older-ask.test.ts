import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { checkLiveT3ThreadAskState, hashReplyText, type DispatchedReplyRecord } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { t3Id } from './t3-id-shapes.js';

/*
 * Before an answer goes out, Dusk looks for the question in T3's history. It reads the newest 120 messages
 * first, and goes back to a question that more of them followed.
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
function say(name: string, role: 'user' | 'assistant', text: string, { runId = null as string | null } = {}) {
  second += 1;
  t3.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)')
    .run(id(name), 'thread-1', role, at(second), JSON.stringify({ text, createdBy: role === 'user' ? 'user' : 'agent', runId }));
}
/** The agent goes on with what does not need the answer, woken each time by another one. */
let page = 0;
const goesOn = (messages: number) => {
  t3.exec('BEGIN');
  for (let i = 0; i < messages; i++) say(`page-${page += 1}`, 'assistant', `Page ${page} is fine.`, { runId: id(`run-${page}`) });
  t3.exec('COMMIT');
};
const look = (askId = id('ask'), sent?: DispatchedReplyRecord[]) => checkLiveT3ThreadAskState(config, 'thread-1', askId, sent);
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
      t3.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES ('item-1', 'thread-1', 'user_message', 'cancelled', ?)`)
        .run(JSON.stringify({ messageId: id('answer') }));
    }],
    ['the run of the answer was rolled back', 'open', () => {
      say('answer', 'user', ANSWER, { runId: id('run') });
      t3.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, 'thread-1', 'rolled_back', NULL, '{}')`).run(id('run'));
    }],
    ['its agent is done', 'closed', () => say('done', 'assistant', 'All set.\n\nDONE\nNeeds operator: none\nDefault: none')],
  ])('counts for the same as one to a new question when %s', async (_what, status, happens) => {
    say('ask', 'assistant', ASK);
    goesOn(FIRST / 2);
    happens();
    expect((await look()).status).toBe(status);
    goesOn(FIRST + 20);
    expect((await look()).status).toBe(status);
  });

  it.each<[string, string, string, () => void]>([
    ['a person answers in T3', 'unavailable', 'closed', () => say('answer', 'user', ANSWER)],
    ['its agent is done', 'unavailable', 'closed', () => say('done', 'assistant', 'All set.\n\nDONE\nNeeds operator: none\nDefault: none')],
    ['a person closes the thread', 'unavailable', 'closed', settles],
    ['its agent goes on', 'open', 'open', () => goesOn(3)],
  ])('is not sent on old knowledge when %s while Dusk looks', async (_what, now, next, happens) => {
    say('ask', 'assistant', ASK);
    goesOn(FIRST + 20);
    const reader = vi.mocked(history.runReader);
    const read = reader.getMockImplementation()!;
    let looks = 0;
    reader.mockImplementation(async (...asked) => {
      const answer = await read(...asked);
      // The newest messages are here, and older ones come next.
      if (asked[1].at(-1)!.includes('ORDER BY m.created_at ASC') && (looks += 1) === 1) happens();
      return answer;
    });
    expect((await look()).status).toBe(now);
    expect((await look()).status).toBe(next);
  });

  it('still goes out when Dusk answered another question and its agent is done with that one', async () => {
    const words = '[Re: Which icon for Copper?]\n\nTake the leaf.';
    const sent = (seconds: number): DispatchedReplyRecord => ({
      cardId: 'card-icon', messageHash: hashReplyText(words), messageId: null, createdAtMs: Date.parse(at(seconds)),
    });
    second = 200;
    say('ask', 'assistant', ASK);
    t3.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)')
      .run(id('icon'), 'thread-1', 'user', at(second += 1), JSON.stringify({ text: words, createdBy: 'agent' }));
    say('done', 'assistant', 'The leaf is in.\n\nDONE\nNeeds operator: none\nDefault: none');
    goesOn(FIRST + 20);
    expect((await look(id('ask'), [sent(200)])).status).toBe('open');
    // The same words went out earlier too, before the messages that Dusk looks at.
    expect((await look(id('ask'), [sent(0), sent(200)])).status).toBe('open');
  });
});
