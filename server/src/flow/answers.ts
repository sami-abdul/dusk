import { REPLY_UNDO_MS } from '@dusk/shared/comms-people';
import { answerKey, answerPlace, answerStands, placeList, type PlacedList } from '@dusk/shared/flow';
import { FLOW_ANSWER_STANDS_MS as DAY, type FlowAnswer, type FlowAnswerFate, type FlowAnswerRequest, type FlowList } from '@dusk/shared/types';
import { hashReplyText } from '../collectors/t3.js';
import type { Store } from '../db.js';

const LATE = 30_000;
const STALL = 1_500;
const RETRY = 3_000;
const GIVE_UP = 120_000;
const CHANGED = 'This has changed since you answered. Look at it again.';
const LATE_WORDS = 'The answer waited too long. Nothing went out. Answer again when you are ready.';
export const NOT_TAKEN = 'T3 did not take the answer. Check the connection and try again.';
export const UNCERTAIN = 'T3 did not answer, so nobody knows whether it arrived. Look into the thread before you send it again.';

type Place = NonNullable<ReturnType<typeof answerPlace>>;
type Row = {
  id: string; press: string; stamp: string; at: number; due: number; state: FlowAnswer['state'] | 'undone';
  thread: string | null; record: string | null; until: number | null; why: string | null;
};

export type Delivery = 'sent' | { why: string; retry?: boolean };
export interface FlowDelivery {
  thread: string;
  words: string;
  record: string;
  uncertain: boolean;
  /** Recheck after waiting on T3, before committing the send. */
  current: () => boolean;
}

interface Dependencies {
  store: Store;
  list: () => FlowList | undefined;
  changed: () => void;
  deliver: (note: FlowDelivery) => Promise<Delivery>;
}

const request = (row: Row): FlowAnswerRequest => JSON.parse(row.press);
function answer(row: Row): FlowAnswer {
  const { reason, ...press } = request(row);
  return { ...press, at: new Date(row.at).toISOString(), state: row.state as FlowAnswer['state'], ...(row.state === 'back' && row.why && { why: row.why }) };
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
  if (press.answer !== undefined && !place.question?.answers.some(choice => choice.label === press.answer)) return CHANGED;
  return null;
}

/**
 * The database decides who can take back or send a press. A timer only asks it to look again.
 * A server can stop with a timer pending, and two servers can start with the same pending rows.
 */
export function createFlowAnswers({ store, list, changed, deliver }: Dependencies) {
  const db = store.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS flow_answers (
      id TEXT PRIMARY KEY, subject TEXT, press TEXT, stamp TEXT, at INTEGER NOT NULL,
      state TEXT NOT NULL, due INTEGER, until INTEGER, thread TEXT, record TEXT, why TEXT
    );
    CREATE INDEX IF NOT EXISTS flow_by_subject ON flow_answers(subject);
  `);
  const byId = db.prepare('SELECT * FROM flow_answers WHERE id = ?');
  const get = (id: string) => byId.get(id) as Row | undefined;
  const timers = new Map<string, NodeJS.Timeout>();
  const sending = new Set<Promise<void>>();
  let stopped = false;
  let nextPrune = 0;
  let cached: { list: FlowList; placed: PlacedList } | undefined;
  function where(press: FlowAnswerRequest) {
    const current = list();
    if (!current) return null;
    if (cached?.list !== current) cached = { list: current, placed: placeList(current) };
    return answerPlace(cached.placed, press);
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
      if (row.state === 'back' && now - row.at >= DAY) return [];
      const place = where(request(row));
      return place && stamp(place) === row.stamp ? [answer(row)] : [];
    });
  }

  function schedule(id: string, ms: number) {
    clearTimeout(timers.get(id));
    if (stopped) return;
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      const task = go(id).catch(() => schedule(id, 1000)).finally(() => sending.delete(task));
      sending.add(task);
    }, Math.max(0, ms)));
  }

  function back(id: string, why: string) {
    db.prepare("UPDATE flow_answers SET state = 'back', why = ? WHERE id = ?").run(why, id);
  }

  /** Claim this try before doing any asynchronous work. A second server can see the claim but cannot dispatch it. */
  function claim(id: string) {
    const row = get(id);
    if (!row || (row.state !== 'waiting' && row.state !== 'going')) return;
    const now = Date.now();
    if (row.due > now) return schedule(id, row.due - now);
    if (row.state === 'going' && row.until! <= now) return back(id, row.why ?? UNCERTAIN);
    if (row.state === 'waiting') {
      if (now - row.at > REPLY_UNDO_MS + LATE) return back(id, LATE_WORDS);
      if (now - row.due > STALL) {
        db.prepare('UPDATE flow_answers SET due = ? WHERE id = ?').run(now + REPLY_UNDO_MS, id);
        return schedule(id, REPLY_UNDO_MS);
      }
    }
    // The server starts without waiting for an optional file on a sleeping share.
    if (!list()) return schedule(id, row.until ? Math.min(500, row.until - now) : 500);
    const press = request(row);
    const place = where(press);
    const problem = check(place, press);
    if (problem || !place?.thread || row.stamp !== stamp(place)) return back(id, row.why === UNCERTAIN ? UNCERTAIN : problem ?? CHANGED);
    const thread = place.thread.id;
    const words = note(place, press);
    if (row.thread && row.thread !== thread) return back(id, row.why === UNCERTAIN ? UNCERTAIN : CHANGED);
    // Look up waiting presses again too. The list can give two questions the same new thread.
    const earlier = db.prepare(`SELECT * FROM flow_answers WHERE rowid < (SELECT rowid FROM flow_answers WHERE id = ?)
      AND state IN ('waiting', 'going')`).all(id) as Row[];
    const until = row.until ?? now + GIVE_UP;
    if (earlier.some(other => (other.thread ?? where(request(other))?.thread?.id) === thread)) {
      // Undo has ended. Give this answer its own deadline, but choose its thread only when it can leave.
      schedule(id, Math.min(250, until - now));
      if (row.state === 'going') return;
      db.prepare("UPDATE flow_answers SET state = 'going', until = ?, why = ? WHERE id = ?").run(until, NOT_TAKEN, id);
      return 'queued' as const;
    }
    const record = row.record ?? store.recordDispatchedReply(thread, null, hashReplyText(words));
    db.prepare(`UPDATE flow_answers SET state = 'going', thread = ?, record = ?, due = ?, until = ?, why = NULL WHERE id = ?`)
      .run(thread, record, until, until, id);
    return { record, thread, words, until, uncertain: row.why === UNCERTAIN, current: () => {
      const next = where(press);
      return !stopped && Date.now() < until && next?.thread?.id === thread && !check(next, press) &&
        row.stamp === stamp(next) && note(next, press) === words;
    } };
  }

  async function go(id: string) {
    const job = store.transaction(() => claim(id));
    if (!job) {
      if (!stopped && !timers.has(id)) changed();
      return;
    }
    changed();
    if (job === 'queued') return;
    // A connection can go silent even after accepting the message. Never start a parallel send.
    let limit: NodeJS.Timeout;
    const timeout = new Promise<Delivery>(resolve => {
      limit = setTimeout(() => resolve({ why: UNCERTAIN }), job.until - Date.now());
    });
    const result = await Promise.race([deliver(job), timeout])
      .catch(() => ({ why: UNCERTAIN, retry: true })).finally(() => clearTimeout(limit));
    store.transaction(() => {
      if (get(id)?.state !== 'going') return;
      if (result === 'sent') {
        db.prepare("UPDATE flow_answers SET state = 'sent' WHERE id = ?").run(id);
        store.recordAudit({ action: 'flow_answer', targetType: 'thread', targetId: job.thread,
          summary: 'You answered in Flow.', detail: null });
      } else if (result.retry && Date.now() < job.until) {
        const due = Math.min(job.until, Date.now() + RETRY);
        db.prepare('UPDATE flow_answers SET due = ?, why = ? WHERE id = ?').run(due, result.why, id);
        schedule(id, due - Date.now());
      } else back(id, result.why);
    });
    if (!stopped) changed();
  }

  function take(press: FlowAnswerRequest) {
    if (!press.answer?.trim() && !press.words?.trim()) return { error: 'Choose an answer or write one.' };
    const result = store.transaction(() => {
      const known = get(press.id);
      if (known?.state === 'undone') return { error: 'You took this answer back. Nothing went out.' };
      if (known) return known.press === JSON.stringify(press) ? { taken: true } : { error: 'This press already has a different answer.' };
      const place = where(press);
      const problem = check(place, press);
      if (problem || !place) return { error: problem ?? CHANGED };
      const subject = answerKey(press);
      const last = db.prepare('SELECT * FROM flow_answers WHERE subject = ? ORDER BY rowid DESC LIMIT 1').get(subject) as Row | undefined;
      const now = Date.now();
      if (last && stamp(place) === last.stamp && answerStands(answer(last), now)) return { error: 'You already answered this.' };
      db.prepare(`INSERT INTO flow_answers(id, subject, press, stamp, at, state, due) VALUES (?, ?, ?, ?, ?, 'waiting', ?)`)
        .run(press.id, subject, JSON.stringify(press), stamp(place), now, now + REPLY_UNDO_MS);
      return { taken: true, added: true };
    });
    if ('error' in result) return { error: result.error! };
    if (result.added) { schedule(press.id, REPLY_UNDO_MS); changed(); }
    return { taken: true };
  }

  function undo(id: string): FlowAnswerFate {
    const fate = store.transaction(() => {
      const row = get(id);
      if (row && row.state !== 'waiting') return row.state;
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
      for (const row of db.prepare("SELECT * FROM flow_answers WHERE state IN ('waiting', 'going')").all() as Row[]) {
        if (row.state === 'going') schedule(row.id, row.due - now);
        else if (now - row.at > REPLY_UNDO_MS + LATE) back(row.id, LATE_WORDS);
        else {
          db.prepare('UPDATE flow_answers SET due = ? WHERE id = ?').run(now + REPLY_UNDO_MS, row.id);
          schedule(row.id, REPLY_UNDO_MS);
        }
      }
    });
  }

  return {
    take, undo, snapshot, resume,
    stop() {
      stopped = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
    async settled() { await Promise.all(sending); },
  };
}
