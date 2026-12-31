import { randomUUID } from 'node:crypto';
import { REPLY_UNDO_MS } from '@dusk/shared/comms-people';
import { answerKey, answerPlace, answerStands, asRead, placeList, type PlacedList } from '@dusk/shared/flow';
import { FLOW_ANSWER_STANDS_MS as DAY, type FlowAnswer, type FlowAnswerFate, type FlowAnswerRequest, type FlowList } from '@dusk/shared/types';
import { FLOW_FILE_WAITING } from '../adapters/flow.js';
import { answeredInFlow } from '../activity.js';
import { hashReplyText } from '../collectors/t3.js';
import type { Store } from '../db.js';
import { closeMissingQuestion } from './cards.js';

const LATE = 30_000;
const STALL = 1_500;
const RETRY = 3_000;
const UNREADABLE = 'Nothing went out, because the newest list could not be read. ';
const FILE_TIMEOUT = UNREADABLE + FLOW_FILE_WAITING;
const GIVE_UP = 120_000;
const CHANGED = 'This has changed since you answered. Look at it again.';
const LATE_WORDS = 'The answer waited too long. Nothing went out. Answer again when you are ready.';
export const NOT_TAKEN = 'T3 did not take the answer. Check the connection and try again.';
export const UNCERTAIN = 'T3 did not answer, so nobody knows whether it arrived. Look into the thread before you send it again.';

type Place = NonNullable<ReturnType<typeof answerPlace>>;
type Row = {
  id: string; press: string; stamp: string; at: number; due: number; state: FlowAnswer['state'] | 'undone';
  returned_at: number | null;
  owner: string | null; thread: string | null; record: string | null; until: number | null; why: string | null;
};

export type Delivery = 'sent' | { why: string; retry?: boolean };
export interface FlowDelivery {
  thread: string;
  words: string;
  record: string;
  uncertain: boolean;
  /** Read the file after waiting on T3, then verify ownership in the dispatch transaction. */
  refresh: () => Promise<string | undefined>;
  current: () => boolean;
}

interface Dependencies {
  store: Store;
  list: () => FlowList | undefined;
  refresh: () => Promise<string | undefined>;
  changed: () => void;
  deliver: (note: FlowDelivery) => Promise<Delivery>;
}

const request = (row: Row): FlowAnswerRequest => JSON.parse(row.press);
function answer(row: Row): FlowAnswer {
  const { asRead: _asRead, ...press } = request(row);
  const result: FlowAnswer = { ...press, at: new Date(row.at).toISOString(), state: row.state as FlowAnswer['state'] };
  if (row.state === 'back' && row.why) {
    result.why = row.why;
    if (row.why === UNCERTAIN) result.unsure = true;
  }
  return result;
}

/** A question follows its ID. An answer without one belongs to this stop in the work alone. */
function stamp({ ask, entry }: Place) {
  if (ask || !entry) return '';
  const point = 'state' in entry && 'step' in entry ? entry : null;
  return JSON.stringify([point?.state, point?.step, entry.why?.reason, entry.since]);
}

function note(place: Place, press: FlowAnswerRequest) {
  const { ask, question, about } = place;
  return [
    'Answer from Flow to ' + (ask ? ask.id + ', ' : '') + about,
    question?.question, press.answer, press.words,
  ].filter(Boolean).join('\n');
}

function check(place: Place | null, press: FlowAnswerRequest) {
  if (!place) return CHANGED;
  if (!place.thread) return 'The list names no thread for this answer.';
  if (press.asRead !== undefined && press.asRead !== asRead(place.question, place.thread.name)) return CHANGED;
  if (press.answer !== undefined && !place.question?.answers.some(choice => choice.label === press.answer)) return CHANGED;
  return null;
}

/**
 * The database decides who can take back or send a press. A timer only asks it to look again.
 * A server can stop with a timer pending, and two servers can start with the same pending rows.
 */
export function createFlowAnswers({ store, list, refresh, changed, deliver }: Dependencies) {
  const db = store.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS flow_answers (
      id TEXT PRIMARY KEY, subject TEXT, press TEXT, stamp TEXT, at INTEGER NOT NULL,
      state TEXT NOT NULL, due INTEGER, until INTEGER, thread TEXT, record TEXT, why TEXT, owner TEXT, returned_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS flow_by_subject ON flow_answers(subject);
  `);
  const hasReturnTime = db.prepare("SELECT 1 FROM pragma_table_info('flow_answers') WHERE name = 'returned_at'");
  if (!hasReturnTime.get()) store.transaction(() => {
    // Another server may have upgraded the table while this one waited for the lock.
    if (!hasReturnTime.get()) db.exec('ALTER TABLE flow_answers ADD COLUMN returned_at INTEGER');
  });
  const pending = db.prepare("SELECT * FROM flow_answers WHERE state IN ('waiting', 'going')");
  const active = new Set<string>();
  let sweep: NodeJS.Timeout;
  const byId = db.prepare('SELECT * FROM flow_answers WHERE id = ?');
  const get = (id: string) => byId.get(id) as Row | undefined;
  const timers = new Map<string, NodeJS.Timeout>();
  const sending = new Set<Promise<void>>();
  let stopped = false;
  let nextPrune = 0;
  let cached: { list: FlowList; placed: PlacedList } | undefined;
  function placed() {
    const current = list();
    if (!current) return null;
    if (cached?.list !== current) cached = { list: current, placed: placeList(current) };
    return cached.placed;
  }
  function where(press: FlowAnswerRequest) {
    const current = placed();
    return current && answerPlace(current, press);
  }

  function latest() {
    return db.prepare(`SELECT * FROM flow_answers WHERE rowid IN
      (SELECT max(rowid) FROM flow_answers WHERE subject IS NOT NULL GROUP BY subject) ORDER BY rowid`).all() as Row[];
  }

  function prune(now: number) {
    if (now < nextPrune) return;
    db.prepare('DELETE FROM flow_answers WHERE at < ?').run(now - 90 * DAY);
    nextPrune = now + DAY;
  }

  function snapshot(): FlowAnswer[] {
    const now = Date.now();
    prune(now);
    return latest().flatMap(row => {
      // A return belongs to the person even after the question has left the list.
      if (row.state === 'back') {
        if (now - (row.returned_at ?? row.at) >= 7 * DAY) return [];
        const returned = answer(row);
        const current = !returned.unsure && placed();
        if (current) {
          const { ask, entry } = returned;
          const present = ask ? current.asks.has(ask) : current.entries.has(entry ?? '');
          if (!present) returned.why = 'It is not in the list any more, so nothing went out.';
        }
        return [returned];
      }
      const place = where(request(row));
      return place && stamp(place) === row.stamp ? [answer(row)] : [];
    });
  }

  function schedule(id: string, ms: number, expectedDue?: number) {
    clearTimeout(timers.get(id));
    if (stopped) return;
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      const task = go(id, expectedDue).catch(() => schedule(id, 1000)).finally(() => sending.delete(task));
      sending.add(task);
    }, Math.max(0, ms)));
  }

  // An elapsed timer counts even after a clock adjustment, unless another server moved the due time.
  function watch(row: Row) {
    if (active.has(row.id) || timers.has(row.id)) return;
    const limit = row.state === 'waiting' ? REPLY_UNDO_MS : RETRY;
    schedule(row.id, Math.min(limit, row.due - Date.now()), row.due);
  }

  function back(row: Row, why: string) {
    if (row.record && why !== UNCERTAIN) store.deleteDispatchedReply(row.record);
    db.prepare("UPDATE flow_answers SET state = 'back', owner = NULL, why = ?, returned_at = ? WHERE id = ?")
      .run(why, Date.now(), row.id);
  }

  // postNote writes reply_id before either transport can send. A command can have no message_id.
  function mayHaveLeft(row: Row) {
    if (!row.record || row.why !== null) return row.why === UNCERTAIN;
    const record = db.prepare('SELECT reply_id FROM dispatched_replies WHERE id = ?').get(row.record);
    return record?.reply_id !== null;
  }

  /** Undo or a second server can win while the file opens. Read the row again under the lock. */
  function claim(id: string, started: number, fileProblem: string | undefined, expectedDue?: number) {
    const row = get(id);
    if (!row || (row.state !== 'waiting' && row.state !== 'going')) return;
    const now = Date.now();
    if (row.due > now && row.due !== expectedDue) return watch(row);
    if (row.due > now) {
      // This timer has elapsed. Do not wait for the same time again behind an earlier answer.
      db.prepare('UPDATE flow_answers SET due = ?, at = min(at, ?) WHERE id = ?').run(now, now, id);
    }
    if (row.until && row.until > now + GIVE_UP) {
      row.until = now + GIVE_UP - RETRY;
      db.prepare('UPDATE flow_answers SET until = ? WHERE id = ?').run(row.until, id);
    }
    const uncertain = mayHaveLeft(row);
    if (row.until && row.until <= now) return back(row, uncertain ? UNCERTAIN : fileProblem ?? row.why ?? NOT_TAKEN);
    if (row.state === 'waiting') {
      if (now - row.at > REPLY_UNDO_MS + LATE) return back(row, LATE_WORDS);
      if (started - row.due > STALL) {
        db.prepare('UPDATE flow_answers SET due = ? WHERE id = ?').run(now + REPLY_UNDO_MS, id);
        return schedule(id, REPLY_UNDO_MS, now + REPLY_UNDO_MS);
      }
    }
    const until = row.until ?? Math.min(started, now) + GIVE_UP;
    // T3 may still confirm a lost reply. Each transport checks the file again before it can send.
    if (fileProblem && !uncertain) {
      const due = Math.min(now + RETRY, until);
      db.prepare("UPDATE flow_answers SET state = 'going', owner = NULL, until = ?, due = ?, why = ? WHERE id = ?")
        .run(until, due, fileProblem, id);
      schedule(id, due - now, due);
      return 'queued' as const;
    }
    // The server starts without waiting for an optional file on a sleeping share.
    if (!list()) return schedule(id, row.until ? Math.min(500, row.until - now) : 500);
    const press = request(row);
    const place = where(press);
    const problem = check(place, press);
    if (problem || !place?.thread || row.stamp !== stamp(place)) return back(row, uncertain ? UNCERTAIN : problem ?? CHANGED);
    const thread = place.thread.id;
    const words = note(place, press);
    if (row.thread && row.thread !== thread) return back(row, uncertain ? UNCERTAIN : CHANGED);
    // Look up waiting presses again too. The list can give two questions the same new thread.
    const earlier = db.prepare(`SELECT * FROM flow_answers WHERE rowid < (SELECT rowid FROM flow_answers WHERE id = ?)
      AND state IN ('waiting', 'going')`).all(id) as Row[];
    const first = earlier.find(other => (other.thread ?? where(request(other))?.thread?.id) === thread);
    if (first) {
      // Even two presses in one thread can have their timers on different servers.
      if (first.state === 'going' || now - first.due >= 1000) watch(first);
      // Undo has ended. Give this answer its own deadline, but choose its thread only when it can leave.
      schedule(id, Math.min(250, until - now));
      if (row.state === 'going') return;
      db.prepare("UPDATE flow_answers SET state = 'going', until = ?, why = ? WHERE id = ?").run(until, NOT_TAKEN, id);
      return 'queued' as const;
    }
    const record = row.record ?? store.recordDispatchedReply(thread, null, hashReplyText(words));
    const owner = randomUUID();
    const summary = answeredInFlow(place.question?.question ?? place.entry?.title ?? place.about);
    db.prepare(`UPDATE flow_answers SET state = 'going', owner = ?, thread = ?, record = ?, due = ?, until = ?, why = NULL WHERE id = ?`)
      .run(owner, thread, record, Math.min(now + RETRY, until), until, id);
    return { record, thread, words, until, owner, summary, uncertain, current: () => {
      const next = where(press);
      return !stopped && get(id)?.owner === owner && Date.now() < until && next?.thread?.id === thread && !check(next, press) &&
        row.stamp === stamp(next) && note(next, press) === words;
    } };
  }

  async function go(id: string, expectedDue?: number) {
    const started = Date.now();
    const row = get(id);
    if (!row || (row.state !== 'waiting' && row.state !== 'going')) return changed();
    // Never hold the database lock while waiting for a folder or the worker.
    active.add(id);
    let checking = false;
    async function readFile() {
      checking = true;
      const problem = await refresh();
      checking = false;
      return problem && UNREADABLE + problem;
    }
    let problem: string | undefined;
    try {
      if (row.until === null) problem = await readFile();
      else if (row.until <= started) problem = row.why ?? NOT_TAKEN;
      else {
        const remaining = Math.min(GIVE_UP, row.until - started);
        let timer: NodeJS.Timeout;
        const limit = new Promise<string>(resolve => {
          timer = setTimeout(() => resolve(FILE_TIMEOUT), remaining);
        });
        problem = await Promise.race([readFile(), limit]).finally(() => clearTimeout(timer));
      }
    } finally {
      active.delete(id);
    }
    if (stopped) return;
    const job = store.transaction(() => claim(id, started, problem, expectedDue));
    if (!job) {
      if (!stopped && !timers.has(id)) changed();
      return;
    }
    changed();
    if (job === 'queued') return;
    // Renew this claim while delivery is in progress. A crash leaves at most one retry interval.
    active.add(id);
    const renew = setInterval(() => {
      if (stopped) return;
      try {
        db.prepare('UPDATE flow_answers SET due = ? WHERE id = ? AND owner = ?')
          .run(Math.min(Date.now() + RETRY, job.until), id, job.owner);
      } catch { /* If the database stays locked, another server can recover the claim. */ }
    }, 1000);
    let limit: NodeJS.Timeout;
    const timeout = new Promise<'timeout'>(resolve => {
      limit = setTimeout(() => resolve('timeout'), Math.min(GIVE_UP, job.until - Date.now()));
    });
    const outcome = await Promise.race([Promise.resolve().then(() => deliver({ ...job, refresh: readFile })), timeout])
      .catch(() => 'failed' as const).finally(() => {
        clearTimeout(limit);
        clearInterval(renew);
        active.delete(id);
      });
    store.transaction(() => {
      const row = get(id);
      if (row?.owner !== job.owner) return;
      // A failed check before dispatch leaves the command safe to try again.
      const result = outcome === 'failed' || outcome === 'timeout'
        ? { why: job.uncertain || mayHaveLeft(row) ? UNCERTAIN : checking ? FILE_TIMEOUT : NOT_TAKEN, retry: outcome === 'failed' }
        : outcome;
      if (result === 'sent') {
        db.prepare("UPDATE flow_answers SET state = 'sent', owner = NULL WHERE id = ?").run(id);
        store.recordAudit({ action: 'flow_answer', targetType: 'thread', targetId: job.thread,
          summary: job.summary, detail: null });
      } else if (stopped || (result.retry && Date.now() < job.until)) {
        // Keep the dispatch identity but clear a definite failure, even on the way out.
        if (result.why !== UNCERTAIN) {
          db.prepare('UPDATE dispatched_replies SET reply_id = NULL, message_id = NULL WHERE id = ?').run(job.record);
        }
        if (stopped) return;
        const due = Math.min(job.until, Date.now() + RETRY);
        db.prepare('UPDATE flow_answers SET due = ?, owner = NULL, why = ? WHERE id = ?').run(due, result.why, id);
        schedule(id, due - Date.now(), due);
      } else back(row, result.why);
    });
    if (!stopped) changed();
  }

  function take(press: FlowAnswerRequest) {
    if (!press.answer?.trim() && !press.words?.trim()) return { error: 'Choose an answer or write one.' };
    const result = store.transaction(() => {
      const known = get(press.id);
      if (known?.state === 'undone') return { error: 'You took this answer back. Nothing went out.' };
      if (known) {
        // A server before the update kept no fingerprint, even when the page already sent one.
        const retry = request(known).asRead === undefined ? { ...press, asRead: undefined } : press;
        return known.press === JSON.stringify(retry) ? { taken: true } : { error: 'This press already has a different answer.' };
      }
      if (!list()) return { error: 'Flow has not read the list yet. Nothing was sent. Try again in a moment.' };
      const place = where(press);
      const problem = check(place, press);
      if (problem || !place) return { error: problem ?? CHANGED };
      const subject = answerKey(press);
      const last = db.prepare('SELECT * FROM flow_answers WHERE subject = ? ORDER BY rowid DESC LIMIT 1').get(subject) as Row | undefined;
      const now = Date.now();
      if (last && stamp(place) === last.stamp && answerStands(answer(last), now)) return { error: 'You already answered this.' };
      if (last?.state === 'waiting' || last?.state === 'going') {
        return { error: 'Your answer before this one is still on its way. Try again in a moment.' };
      }
      db.prepare(`INSERT INTO flow_answers(id, subject, press, stamp, at, state, due) VALUES (?, ?, ?, ?, ?, 'waiting', ?)`)
        .run(press.id, subject, JSON.stringify(press), stamp(place), now, now + REPLY_UNDO_MS);
      return { taken: true, due: now + REPLY_UNDO_MS };
    });
    if ('error' in result) return { error: result.error! };
    if (result.due) { schedule(press.id, REPLY_UNDO_MS, result.due); changed(); }
    return { taken: true };
  }

  function undo(id: string): FlowAnswerFate {
    const fate = store.transaction(() => {
      const row = get(id);
      if (row && row.state !== 'waiting') return row.state;
      // The snapshot omits a missing question both before and after Undo. Clear its card while we still know the press.
      if (row) {
        const press = request(row);
        if (press.ask && !where(press)) {
          const card = store.getCardByFingerprint('flow:' + press.ask);
          if (card?.status === 'done' && card.resolvedAt === new Date(row.at).toISOString()) closeMissingQuestion(store, card, list());
        }
      }
      // Keep a tombstone even when this request won the race against the press.
      db.prepare("INSERT OR REPLACE INTO flow_answers(id, state, at) VALUES (?, 'undone', ?)").run(id, Date.now());
      return 'undone' as const;
    });
    if (fate === 'undone') {
      clearTimeout(timers.get(id));
      timers.delete(id);
      changed();
    }
    return fate;
  }

  function resume() {
    const now = Date.now();
    store.transaction(() => {
      prune(now);
      for (const row of pending.all() as Row[]) {
        if (row.state === 'going') watch(row);
        else if (now - row.at > REPLY_UNDO_MS + LATE) back(row, LATE_WORDS);
        else {
          db.prepare('UPDATE flow_answers SET due = ? WHERE id = ?').run(now + REPLY_UNDO_MS, row.id);
          schedule(row.id, REPLY_UNDO_MS, now + REPLY_UNDO_MS);
        }
      }
    });
    // Another server may have accepted a press and died without leaving a timer here.
    sweep = setInterval(() => {
      try {
        for (const row of pending.all() as Row[]) {
          // A deadline beyond a full Undo interval means the clock went back.
          const left = row.due - Date.now();
          if (row.state === 'waiting' && left >= -STALL && left <= REPLY_UNDO_MS) continue;
          watch(row);
        }
      } catch { /* A busy database gets another look on the next pass. */ }
    }, 15_000);
    sweep.unref();
  }

  return {
    take, undo, snapshot, resume,
    stop() {
      stopped = true;
      clearInterval(sweep);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
    async settled() { await Promise.all(sending); },
  };
}
