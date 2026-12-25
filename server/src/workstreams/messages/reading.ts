import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import type { CommsPeople } from '../../comms/people.js';
import type { Store } from '../../db.js';
import { INTERRUPTED, type LlmResult, type SendCheck } from '../../services/automation-llm.js';
import type { FoundList } from '../found/look.js';
import { Contacts } from './contacts.js';
import { CALLS_A_DAY, CALLS_AN_HOUR, personLinkId, type Entry, type MessageLog, type PersonLink, type ReadMessage } from './log.js';
import type { Matter, Matters } from './matters.js';
import {
  ANSWER_SCHEMA, answerValidator, buildQuestion, canQuote, questionScope, verifyAnswer, wordsHash,
  type CandidateTalk, type MessagesQuestion,
} from './question.js';
import { entryOf } from './round.js';
import { talkOf } from './talks.js';

/*
 * Asks the picked plan what recent conversations are about, one group at a time, within hourly and daily bounds.
 * Each message is read once for its words and group; what changes during a call is checked again before anything is saved.
 */

const DAY_MS = 86_400_000;
/** At the first start only the last 30 days go out. */
export const OLDEST_MS = 30 * DAY_MS;
/** A conversation has to be quiet this long before a scheduled run sends it. */
export const QUIET_MS = 3 * 60_000;
/** Limits per run, per hour and per day. */
export const CALLS_A_RUN = 4;
export const RUN_MS = 60_000;
const RETRY_MS = 6 * 3_600_000;

const NOT_USABLE = 'The plan gave no usable answer about some messages.';
const STOPPED_GONE = 'Something in these messages changed during the run, so nothing was sent.';

export interface MessagesPlan {
  name: string;
  id: string;
  ask: <T>(prompt: string, schema: Record<string, unknown>, validator: z.ZodType<T, z.ZodTypeDef, unknown>, allow: SendCheck) => Promise<LlmResult<T>>;
  permit: SendCheck;
  byHand: boolean;
  mayRead: (row: { workspace: string; groupId?: string | null }) => boolean;
  signal: AbortSignal;
}

export interface ReadOutcome {
  summary: string;
  did: string;
  stopped: string;
  error?: string;
}

export interface ReaderDeps {
  store: Store;
  log: MessageLog;
  people: CommsPeople;
  hiddenGroups: () => ReadonlySet<string>;
  listNow: () => FoundList | null;
  mattersNow: () => Matters;
  letGo: () => void;
  changed: () => void;
  now?: () => number;
}

const timeOf = (at: string | null | undefined) => (at ? Date.parse(at) || 0 : 0);
const some = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** Keeps failure cooldowns across runs so a broken conversation does not starve the hourly budget. */
export class MessageReader {
  private readonly failures = new Map<string, { plan: string; at: number }>();

  constructor(private readonly deps: ReaderDeps) {}

  async read(plan: MessagesPlan): Promise<ReadOutcome> {
    const { store, log, people, hiddenGroups, listNow, mattersNow, letGo, changed, now = Date.now } = this.deps;
    const started = now();
    letGo();
    const list = listNow();
    if (!list) return { summary: 'No workstreams yet to match messages to.', did: '', stopped: '' };

    const hidden = hiddenGroups();
    const matters = mattersNow();
    const contacts = new Contacts(list, matters, people, hidden, store, (scope, login) => log.confirmedSender(scope, login));

    // Gather all conversations with unread quotable messages from the last 30 days.
    const oldestAt = started - OLDEST_MS;
    const byScope = new Map<string, CandidateTalk[]>();
    const ids = (store.db.prepare('SELECT id FROM comms_items').all() as { id: string }[]).map(({ id }) => id);
    for (const id of ids) {
      const item = store.getCommsById(id);
      if (!item || !plan.mayRead(item)) continue;
      const talk = talkOf(item);
      if (talk.draft || !talk.said.length) continue;
      if (talk.group && hidden.has(talk.group)) continue;
      const latestAt = Math.max(...talk.said.map((s) => timeOf(s.at)));
      if (!plan.byHand && started - latestAt < QUIET_MS) continue;
      const scope = questionScope(talk.group, list, matters);
      const unreadKeys = new Set<string>();
      let newestUnreadAt = 0;
      for (const said of talk.said) {
        const at = timeOf(said.at);
        if (at < oldestAt) continue;
        const existing = log.of(said.key);
        if (existing.some((e) => e.said !== null || e.link === 'certain')) continue;
        if (log.hasRead(said.key, wordsHash(scope, talk.group, said.text))) continue;
        if (!canQuote(said.text, talk.mailSubject)) continue;
        unreadKeys.add(said.key);
        if (at > newestUnreadAt) newestUnreadAt = at;
      }
      if (!unreadKeys.size) continue;
      const group = byScope.get(scope) ?? [];
      group.push({ talk, unreadKeys, newestUnreadAt });
      byScope.set(scope, group);
    }

    // Newest unread conversations first within each group, and newest group first.
    const queues = [...byScope.entries()]
      .map(([scope, talks]) => ({
        scope,
        talks: talks.sort((a, b) => b.newestUnreadAt - a.newestUnreadAt),
      }))
      .sort((a, b) => b.talks[0].newestUnreadAt - a.talks[0].newestUnreadAt);

    let calls = 0;
    let foundCount = 0;
    let readCount = 0;
    const reasons = new Set<string>();
    const end = (stop?: string, error?: string): ReadOutcome => {
      if (stop) reasons.add(stop);
      const did = foundCount > 0
        ? `Linked ${some(foundCount, 'message')} to your work.`
        : readCount > 0 ? `Read ${some(readCount, 'message')}; none matched open work.` : '';
      const stopped = [...reasons].join(' ');
      return { summary: `${did || (stopped ? '' : 'No new messages to read.')} ${stopped}`.trim(), did, stopped, ...(error ? { error } : {}) };
    };

    const batchKey = (q: MessagesQuestion) => `${q.scope}:${[...q.messages.values()].map((m) => `${m.said.key}:${m.words}`).join('|')}`;
    const rests = (key: string) => {
      const last = this.failures.get(key);
      return !plan.byHand && last?.plan === plan.id && now() - last.at < RETRY_MS;
    };

    const stillGood = (q: MessagesQuestion): boolean => {
      const curList = listNow();
      if (!curList) return false;
      const curHidden = hiddenGroups();
      const curMatters = mattersNow();
      return q.talks.every((askedTalk) => {
        const item = store.getCommsById(askedTalk.id);
        if (!item || !plan.mayRead(item)) return false;
        const group = item.groupId ?? null;
        if (group !== askedTalk.group || (group && curHidden.has(group))) return false;
        if (questionScope(group, curList, curMatters) !== q.scope) return false;
        const talk = talkOf(item);
        if (talk.draft) return false;
        const byKey = new Map(talk.said.map((s) => [s.key, s]));
        return askedTalk.asked.every((m) => {
          const cur = byKey.get(m.said.key);
          return cur !== undefined && wordsHash(q.scope, group, cur.text) === m.words;
        });
      });
    };

    for (const queue of queues) {
      let pending = queue.talks;
      while (pending.length > 0) {
        const stop = plan.permit();
        if (stop) return end(stop);
        const curNow = now();
        if (log.isHourFull(curNow)) return end(`No more for now: ${CALLS_AN_HOUR} an hour is the limit.`);
        if (log.isDayFull(curNow)) return end(`No more for now: ${CALLS_A_DAY} a day is the limit.`);
        if (calls >= CALLS_A_RUN || curNow - started > RUN_MS) return end('A later run goes on with the others.');

        const curList = listNow();
        if (!curList) return end();
        const curHidden = hiddenGroups();
        const curMatters = mattersNow();
        const curContacts = new Contacts(curList, curMatters, people, curHidden, store, (s, l) => log.confirmedSender(s, l));
        const question = buildQuestion(queue.scope, pending, curList, curMatters, curHidden, log, curContacts);
        if (!question) break;
        pending = question.remaining;

        const key = batchKey(question);
        if (rests(key)) continue;

        const result = await plan.ask(question.prompt, ANSWER_SCHEMA, answerValidator, () => plan.permit() ?? (stillGood(question) ? null : STOPPED_GONE));
        if (result.ok || result.sent) {
          calls++;
          log.countCall(now());
        }
        if (plan.signal.aborted) return end(undefined, INTERRUPTED);
        if (!result.ok && result.tooLong) {
          reasons.add('Some conversations were too long for this plan.');
          continue;
        }
        if (!result.ok && result.refused) {
          const why = plan.permit();
          if (why) return end(why);
          continue;
        }
        if (!result.ok && !result.unusable) {
          if (result.sent) this.failures.set(key, { plan: plan.id, at: now() });
          return end(undefined, result.error);
        }
        if (!result.ok) {
          this.failures.set(key, { plan: plan.id, at: now() });
          reasons.add(NOT_USABLE);
          continue;
        }

        this.failures.delete(key);
        const applied = this.applyAnswer(question, result.data, plan);
        foundCount += applied.linked;
        readCount += applied.read;
        if (applied.linked > 0 || applied.people > 0) changed();
      }
    }

    return end();
  }

  /** Re-checks conversation, group, words, existing entries and matters after the plan answers, then saves. */
  private applyAnswer(question: MessagesQuestion, raw: z.infer<typeof answerValidator>, plan: MessagesPlan): { linked: number; read: number; people: number } {
    const { store, log, hiddenGroups, listNow, mattersNow, letGo, now = Date.now } = this.deps;
    letGo();
    const curList = listNow();
    if (!curList) return { linked: 0, read: 0, people: 0 };
    const curHidden = hiddenGroups();
    const curMatters = mattersNow();
    const verified = verifyAnswer(question, raw, curMatters);
    const byMsg = Map.groupBy(verified.matches, (m) => m.asked.id);
    const atIso = new Date(now()).toISOString();

    const put: Entry[] = [];
    const drop: string[] = [];
    const readRows: ReadMessage[] = [];
    const abouts = new Set<string>();
    const validItems = new Set<string>();

    for (const askedTalk of question.talks) {
      const item = store.getCommsById(askedTalk.id);
      if (!item || !plan.mayRead(item)) continue;
      const group = item.groupId ?? null;
      if (group !== askedTalk.group || (group && curHidden.has(group))) continue;
      if (questionScope(group, curList, curMatters) !== question.scope) continue;
      const talk = talkOf(item);
      if (talk.draft) continue;
      validItems.add(talk.id);
      const byKey = new Map(talk.said.map((s) => [s.key, s]));
      for (const asked of askedTalk.asked) {
        const said = byKey.get(asked.said.key);
        if (!said || wordsHash(question.scope, group, said.text) !== asked.words) continue;
        readRows.push({ message: said.key, words: asked.words, item: talk.id, at: atIso });
        const existing = log.of(said.key);
        // Never overwrite what is already certain or decided by the person.
        if (existing.some((e) => e.said !== null || e.link === 'certain')) continue;
        const msgMatches = byMsg.get(asked.id) ?? [];
        for (const match of msgMatches) {
          const matter = curMatters.get(match.about);
          if (!matter) continue;
          if (matter.group && curHidden.has(matter.group)) continue;
          if ((curMatters.isApart(group) || curMatters.isApart(matter.group)) && group !== matter.group) continue;
          if (existing.some((e) => e.about === match.about && e.link !== 'proposed')) continue;
          const entry = entryOf(said, talk, { about: match.about, link: 'read', why: match.why, words: match.quote }, null);
          put.push(entry);
          abouts.add(match.about);
          // Drop any older rule-proposed entry on this message if it's for a different matter.
          for (const prev of existing) if (prev.link === 'proposed' && !prev.said && prev.about !== match.about) drop.push(prev.id);
        }
      }
    }

    const newPeople: PersonLink[] = [];
    for (const p of verified.people) {
      if (!validItems.has(p.item)) continue;
      if (log.hasPersonDecision(p.scope, p.login, p.sender)) continue;
      newPeople.push({ id: personLinkId(p.scope, p.login, p.sender), scope: p.scope, login: p.login, sender: p.sender, item: p.item, said: null, at: atIso });
    }

    const matters: Matter[] = [];
    for (const about of abouts) {
      const m = curMatters.get(about);
      if (m && !isDeepStrictEqual(m, log.matters.get(about))) matters.push(m);
    }

    log.save({ put, drop, matters, read: readRows, people: newPeople });
    return { linked: put.length, read: readRows.length, people: newPeople.length };
  }
}
