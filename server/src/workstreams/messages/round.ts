import { createHash } from 'node:crypto';
import { clipLine } from '@dusk/shared/comms-people';
import { isDeepStrictEqual } from 'node:util';
import { loose } from '../../asks/words.js';
import { each, type Slices } from '../found/slices.js';
import type { Entry, MessageLog } from './log.js';
import type { Matters, Named } from './matters.js';
import type { Draft, Note, NotedTalk, Notes } from './notes.js';
import { lineOf } from './signs.js';
import type { Said, Talk } from './talks.js';

/*
 * Holds what was said against the list, and says what the log has to have otherwise. Nothing here changes anything: a
 * round takes a while with thousands of conversations, and all of it is written down at the end.
 */

const TITLE_CHARS = 80;

export interface Known {
  log: MessageLog;
  notes: Notes;
  matters: Matters;
  /** A stored conversation with its words. */
  read: (id: string) => Talk | null;
  /** The thread that wrote a draft, as `<environmentId>:<threadId>`. */
  threadOf: (draft: Pick<Draft, 'thread' | 'link'>) => string;
}

/** Why a message stands under something. `thread` when it is there because of who wrote it. */
type Reason = Named & Partial<Pick<Entry, 'thread'>>;

/** What the log has to have otherwise. */
export interface News {
  put: Map<string, Entry>;
  drop: Set<string>;
}

const idOf = (message: string, about: string) => createHash('sha1').update(`${message}\n${about}`).digest('hex').slice(0, 20);
const isYes = ({ link, said }: Entry) => said === 'confirmed' || ((link === 'certain' || link === 'read') && said === null);
/** A thread that got a task goes on to its pull request, and never back. */
const stepOf = (about: string) => ['thread:', 'task:', 'pull:'].findIndex((start) => about.startsWith(start));

/** A message under a matter where it did not stand yet. */
export const entryOf = (
  said: Said, talk: Pick<Talk, 'id' | 'chat' | 'group' | 'channel'>, { about, link, why, words, thread = null }: Omit<Reason, 'link'> & Pick<Entry, 'link'>, draft: string | null,
): Entry => ({
  id: idOf(said.key, about), message: said.key, about, link, said: null, why, words, draft, thread, out: said.out, who: said.who, text: lineOf(said.text, words), at: said.at,
  channel: talk.channel, item: talk.id, chat: talk.chat, group: talk.group,
});

/** All that a message says of itself, and what follows from who wrote it. */
function reasonsFor(note: Note, talk: NotedTalk, draft: Draft | null, stand: readonly Entry[], answered: readonly Entry[], { log, matters, threadOf }: Known): Reason[] {
  const found = new Map<string, Reason>();
  const add = (reason: Reason) => { if (found.get(reason.about)?.link !== 'certain') found.set(reason.about, reason); };
  const sure = () => [...found.values()].filter(({ link }) => link === 'certain');
  if (note.signs) matters.named(note.signs, talk.group).forEach(add);
  if (talk.subject) for (const { why, ...one } of matters.named(talk.subject, talk.group)) add({ ...one, why: `Its subject ${why.charAt(0).toLowerCase()}${why.slice(1)}`, words: null });
  for (const { about } of answered) add({ about, link: 'certain', why: 'Your answer to a message about this', words: null });
  // One that says itself what it is about can be about something else than its thread.
  if (draft && !sure().length) {
    const thread = draft.thread && threadOf(draft);
    const now = thread && matters.ofThread(thread);
    // A thread that nobody knows now is on a machine that is away, or put away.
    const was = thread && stand.find((entry) => entry.thread === thread);
    const about = thread ? null : log.reminders.get(draft.id)?.about;
    if (now) add({ about: now.about, link: 'certain', why: `Written by ${clipLine(now.title, TITLE_CHARS)}`, words: null, thread });
    else if (was) add({ about: was.about, link: 'certain', why: was.why, words: null, thread });
    else if (about) add({ about, link: 'certain', why: 'Your reminder', words: null });
  }
  // What names a task and the pull request for it is about one thing, and stands under the pull request alone.
  const pulls = sure();
  return [...found.values()].filter(({ about }) => !pulls.some((one) => matters.isFor(one.about, about)));
}

/** What the messages of these conversations name, against what the log has. `isNews` says which of them are not as they were. */
export function* holding(known: Known, ids: Iterable<string>, isNews: (id: string) => boolean): Slices<News> {
  const { log, notes, matters } = known;
  const news: News = { put: new Map(), drop: new Set() };
  yield* each(ids, (id) => {
    const noted = notes.get(id);
    let talk: Talk | null | undefined;
    const read = (message: string) => {
      talk ??= known.read(id);
      const said = talk?.said.find(({ key }) => key === message);
      return said && { said, talk: talk! };
    };
    const now = new Map<string, readonly Entry[]>();
    for (const note of noted?.said ?? []) {
      const [stand, draft] = [log.of(note.key), notes.draftOf(note, noted!)];
      const answered = note.answers ? (now.get(note.answers) ?? log.of(note.answers)).filter(isYes) : [];
      const found = reasonsFor(note, noted!, draft, stand, answered, known);
      if (!stand.length && !found.length) continue;
      const next = nextOf({ stand, found, group: noted!.group, draft: draft?.id ?? null, isNews: isNews(id), read: () => read(note.key), known });
      now.set(note.key, next);
      for (const entry of next) if (!stand.includes(entry)) news.put.set(entry.id, entry);
      for (const entry of stand) if (!next.some((one) => one.id === entry.id)) news.drop.add(entry.id);
    }
  }, 20);
  yield;
  // One that a person put under a thread, or whose conversation is gone, goes with the thread too.
  for (const entry of log.entries.values()) {
    if (news.put.has(entry.id) || news.drop.has(entry.id)) continue;
    const about = later(entry.about, matters.ofThread(entry.thread ?? (entry.about.startsWith('thread:') ? entry.about.slice('thread:'.length) : ''))?.about);
    if (about !== entry.about) news.put.set(entry.id, { ...entry, about });
  }
  return news;
}

const later = (about: string, now: string | undefined) => (now && stepOf(now) > stepOf(about) ? now : about);

interface Standing {
  stand: readonly Entry[];
  found: readonly Reason[];
  group: string | null;
  draft: string | null;
  isNews: boolean;
  read: () => { said: Said; talk: Talk } | undefined;
  known: Known;
}

const stillQuotes = (entry: Entry, fresh: { said: Said; talk: Talk }): boolean => {
  if (!entry.words) return true;
  const hay = entry.why.includes('from its subject') ? (fresh.talk.mailSubject ?? '') : fresh.said.text;
  return loose(hay).text.includes(loose(entry.words).text);
};

/** Where a message stands from now on. What the person said of it holds, and those that are as they were are the same objects. */
function nextOf({ stand, found, group, draft, isNews, read, known: { log, matters } }: Standing): Entry[] {
  const isSure = found.some(({ link }) => link === 'certain');
  const left = new Set(found);
  const next: Entry[] = [];
  // Two can come to stand under one matter, when a thread gets the pull request that the message names. The one with the person's word stays.
  for (const entry of [...stand].sort((a, b) => Number(b.said !== null) - Number(a.said !== null))) {
    const reason = [...left].find(({ about, thread }) => (thread && thread === entry.thread) || about === entry.about);
    if (reason) left.delete(reason);
    // Asked once, it stays a question until something is sure. A plan reading gives way to certainty or a move to another group.
    if (!entry.said && (reason?.link ?? entry.link) === 'proposed' && isSure) continue;
    if (!reason && !entry.said && (entry.link === 'proposed' ? isSure : entry.link === 'read' ? isSure || entry.group !== group : entry.link && matters.isComplete)) continue;
    const { link, why, words, thread = null } = reason ?? entry;
    const isLess = link === 'proposed' && entry.link === 'certain' && !matters.isComplete;
    const same = { ...entry, ...(isLess ? {} : { link, why, words, thread }), draft, about: later(entry.about, reason?.about) };
    const fresh = isNews || same.words !== entry.words ? read() : undefined;
    if (!reason && !entry.said && entry.link === 'read' && fresh && !stillQuotes(entry, fresh)) continue;
    const now = fresh ? { ...entryOf(fresh.said, fresh.talk, same, draft), id: entry.id, said: entry.said, at: entry.at } : same;
    next.push(isDeepStrictEqual(now, entry) ? entry : now);
  }
  for (const reason of left) {
    // It is asked about once and never again, also when the person said no.
    if (reason.link === 'proposed' && (stand.length || isSure)) continue;
    const fresh = read();
    if (!fresh) continue;
    // What they said of the draft holds for the message that it became.
    const said = log.of(`draft:${draft}`).find(({ about }) => about === reason.about)?.said ?? null;
    next.push({ ...entryOf(fresh.said, fresh.talk, reason, draft), said });
  }
  return next;
}
