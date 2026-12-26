import { isDeepStrictEqual } from 'node:util';
import type { WorkMessageChange, WorkMessagesAnswer, WorkReminderMade, WorkReminderMake } from '@dusk/shared/types';
import type { CommsPeople } from '../../comms/people.js';
import { threadAt } from '../../contexts/grouping.js';
import type { Store } from '../../db.js';
import { NotListedError, RefusedError, type FoundWorkstreams } from '../found/service.js';
import { each, inTurns, type Slices } from '../found/slices.js';
import { answerOf, timeOf, visible, type Whereabouts } from './answer.js';
import { Contacts } from './contacts.js';
import { MessageLog, type Entry } from './log.js';
import { Matters, WHOLE } from './matters.js';
import { Notes } from './notes.js';
import { reminderFor } from './remind.js';
import { entryOf, holding, proposing, type Known, type News } from './round.js';
import { signsIn } from './signs.js';
import { talkOf, type Talk } from './talks.js';

/*
 * Finds what was said about the person's work, and keeps it. It reads each stored conversation once and remembers only
 * what the messages in it name. News of a conversation or of the list is taken in a moment later, in short turns.
 */

/** News comes in bursts, as with a file of forty messages. */
const SOON_MS = 2_000;
/** The least time between two rounds, and how much longer than a round the pause after it is. */
const PAUSE_MS = 5_000;
const PAUSE_TIMES = 20;
/** How long until it tries again after one that failed. */
const FAILED_MS = 600_000;
export interface MessagesDependencies {
  store: Store;
  found: Pick<FoundWorkstreams, 'work' | 'filing'>;
  people: CommsPeople;
  /** The ID that T3 gave this computer. */
  device: () => string;
  /** The groups that the person hid. */
  hiddenGroups: () => ReadonlySet<string>;
  /** The workspace of what stands in a group, for a reminder to somebody without a conversation. */
  workspaceOf: (group: string | null) => string;
  /** What an open page shows is another. */
  changed: () => void;
  /** There is a new draft in Comms. */
  wrote: () => void;
  warn?: (err: unknown) => void;
}

export class WorkMessages {
  private readonly log: MessageLog;
  private readonly notes = new Notes();
  /** The conversations with those that something waits on, with their words. */
  private near: ReadonlyMap<string, Talk> = new Map();
  /** What changed since the last round. All of it before the first one. */
  private news: Set<string> | 'all' = 'all';
  /** Conversations that are gone, until the log has let go of them. */
  private readonly gone = new Set<string>();
  private last: { list: unknown; kept: unknown; reviews: number; matters: Matters } | null = null;
  /** The list that everything was held against. */
  private heldTo: { list: unknown; kept: unknown; reviews: number } | null = null;
  private round: Promise<void> | null = null;
  private timer?: NodeJS.Timeout;
  private nextAt = 0;
  private isFailed = false;
  private isStopped = false;

  constructor(private readonly deps: MessagesDependencies) {
    const { db } = deps.store;
    this.log = new MessageLog(deps.store);
    const said = ['channel', 'direction', 'state', 'contact', 'subject', 'full_text', 'sent_text', 'messages_json', 'conversation_key', 'linked_reply_json', 'group_id'];
    const all = (row: string) => said.map((column) => `${row}.${column}`).join(', ');
    db.function('work_said', (id) => {
      this.hear(String(id));
      return null;
    });
    db.function('work_said_no_more', (id) => {
      this.gone.add(String(id));
      this.hear(String(id));
      return null;
    });
    db.exec(`
      CREATE TEMP TRIGGER IF NOT EXISTS work_comms_added AFTER INSERT ON main.comms_items BEGIN SELECT work_said(NEW.id); END;
      CREATE TEMP TRIGGER IF NOT EXISTS work_comms_edited AFTER UPDATE ON main.comms_items WHEN (${all('OLD')}) IS NOT (${all('NEW')}) BEGIN SELECT work_said(NEW.id); END;
      CREATE TEMP TRIGGER IF NOT EXISTS work_comms_removed AFTER DELETE ON main.comms_items BEGIN SELECT work_said_no_more(OLD.id); END;
    `);
  }

  /** To call when the list can be another one. Nothing is done when nothing is new. */
  noticed(): void {
    if (this.isStopped || this.timer || this.round || !this.hasNews()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.goOn();
    }, Math.max(SOON_MS, this.nextAt - Date.now())).unref();
  }

  /** To call before the store closes. */
  stop(): void {
    this.isStopped = true;
    clearTimeout(this.timer);
  }

  /** Takes in at once all that is new, for a test and for a check of real work. */
  async caughtUp(): Promise<void> {
    do await this.goOn();
    while (this.hasNews() && !this.isFailed);
  }

  /** All that was said about what is in a workstream. */
  answer(id: string): WorkMessagesAnswer {
    this.letGo();
    return answerOf(id, this.log.entries.values(), this.matters(), this.whereabouts(), this.deps.hiddenGroups());
  }

  /** What the person says of a message. */
  change(id: string, change: WorkMessageChange): void {
    this.letGo();
    const entry = this.log.entries.get(id);
    if (!entry || !visible(entry, this.matters(), this.whereabouts(), this.deps.hiddenGroups())) throw new NotListedError('This message is no longer here. Reload to see what is.');
    if ('about' in change) this.put(entry, change.about);
    else if ('link' in change) this.log.save({ put: [{ ...entry, said: change.link }] });
    else if (entry.link) this.log.save({ put: [{ ...entry, said: null }] });
    else {
      // Only the person put it here. It stands again where it was before.
      const others = this.log.of(entry.message).filter((one) => one !== entry && one.said === 'not_about_it');
      this.log.save({ drop: [id], put: others.map((one) => ({ ...one, said: null })) });
    }
    // What the person wrote in answer to it stands where it does.
    this.hear(entry.item);
    this.deps.changed();
  }

  /** Writes the draft of a reminder, or finds the one that is still open. The person sends it. */
  remind(workstream: string, { about, to }: WorkReminderMake): WorkReminderMade {
    const { store, found, people, hiddenGroups, workspaceOf } = this.deps;
    const matters = this.matters();
    const hidden = hiddenGroups();
    const matter = matters.get(about);
    if (!matter || !matters.visibleIn(matter, workstream, hidden)) throw new NotListedError('That task or pull request is no longer in this workstream. Reload to see where it went.');
    // A pull request can wait on whoever has its task.
    const its = matters.waits.filter((one) => one.called === to && matters.visibleIn(one.matter, workstream, hidden));
    const waiting = its.find((one) => one.matter.about === about) ?? its.find((one) => matters.belongTogether(about, one.matter.about));
    if (!waiting) throw new RefusedError(`This does not wait on ${to} any more.`);
    // The label on the button can stay the same when the assignee changes.
    for (const [id, one] of this.log.reminders) {
      if (one.about !== about || one.person !== waiting.on) continue;
      const draft = store.getCommsById(id);
      if (draft?.state !== 'pending_review' || draft.direction !== 'outbound_draft') continue;
      const group = draft.groupId ?? null;
      if (group && hidden.has(group)) continue;
      if (matters.mayCross(group, matter.group) && matters.mayCross(group, waiting.matter.group)) return { conversation: id };
    }
    const chats = new Contacts(found.work().list!, matters, people, hidden).chatsWith(waiting.on, matter.group);
    const [chat] = chats.filter(({ yoursAt }) => yoursAt).sort((a, b) => timeOf(b.yoursAt) - timeOf(a.yoursAt) || b.lastContact - a.lastContact);
    const draft = reminderFor(waiting, chat ? store.getCommsById(chat.row.itemId) : null, workspaceOf(matter.group));
    store.transaction(() => {
      store.upsertCommsItem(draft);
      const group = chat?.groupId ?? matter.group;
      if (group) store.db.prepare('UPDATE comms_items SET group_id = ? WHERE id = ?').run(group, draft.id);
      this.log.remind(draft.id, { about, person: waiting.on });
    });
    this.deps.wrote();
    return { conversation: draft.id };
  }

  private put(entry: Entry, to: string): void {
    const matters = this.matters();
    const origin = matters.get(entry.about)!;
    if (to === 'workstream' && origin.places.length !== 1) throw new RefusedError('Pick a task or build in one workstream.');
    const matter = matters.get(to === 'workstream' ? `${WHOLE}${origin.places[0]}` : to);
    if (!matter) throw new NotListedError('That task or pull request is no longer in the list. Reload to see where it went.');
    const group = this.whereabouts()(entry)?.group ?? entry.group;
    if (!matters.mayCross(origin.group, matter.group) || !matters.mayCross(group, matter.group)
      || !matter.places.some((id) => matters.visibleIn(matter, id, this.deps.hiddenGroups()))) throw new RefusedError('Pick a task in the same group.');
    if (matter.about === entry.about) return this.log.save({ put: [{ ...entry, said: 'confirmed' }] });
    const there = this.log.of(entry.message).find(({ about }) => about === matter.about);
    const { item, chat, channel, out, who, text, at, draft } = entry;
    const talk = { id: item, chat, group, channel, subject: null, said: [], draft: null };
    const moved = there ?? entryOf({ key: entry.message, out, who, text, at }, talk, { about: matter.about, link: null, why: 'You put it here', words: null }, draft);
    this.log.save({ put: [{ ...entry, said: 'not_about_it' }, { ...moved, said: 'confirmed' }], matters: [matter] });
  }

  /** The conversation that holds a message now, which can be a newer copy of the one that it was found in. */
  private whereabouts(): Whereabouts {
    const { db } = this.deps.store;
    const [byId, byChat] = ['id = ?', 'conversation_key = ? ORDER BY updated_at DESC LIMIT 1'].map((which) => db.prepare(`SELECT id, group_id AS "group" FROM comms_items WHERE ${which}`));
    const known = new Map<string, { id: string; group: string | null } | null>();
    return ({ item, chat }) => {
      if (!known.has(item)) known.set(item, (byId.get(item) ?? (chat ? byChat.get(chat) : null) ?? null) as { id: string; group: string | null } | null);
      return known.get(item)!;
    };
  }

  private hear(id: string): void {
    if (this.news !== 'all') this.news.add(id);
    this.noticed();
  }

  private letGo(): void {
    if (!this.gone.size) return;
    this.log.takenOut(this.gone);
    this.gone.clear();
  }

  private matters(): Matters {
    const { list, kept, reviews, now } = this.deps.found.work();
    if (!this.last || this.last.list !== list || this.last.kept !== kept || this.last.reviews !== reviews) {
      this.last = { list, kept, reviews, matters: new Matters({ list, kept, now: now(), known: this.log.matters, groupOfPlace: (place) => this.deps.found.filing().groupOfPlace(place) }) };
    }
    return this.last.matters;
  }

  private hasNews(): boolean {
    const { list, kept, reviews } = this.deps.found.work();
    if (this.isStopped || !list) return false;
    return this.news === 'all' || this.news.size > 0 || this.heldTo?.list !== list || this.heldTo.kept !== kept || this.heldTo.reviews !== reviews;
  }

  /** One round at a time. */
  private goOn(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    return this.round ??= this.work().finally(() => {
      this.round = null;
      this.noticed();
    });
  }

  private async work(): Promise<void> {
    const began = Date.now();
    try {
      await inTurns(this.unlessStopped(this.takeIn()));
      this.isFailed = false;
    } catch (err) {
      // Nobody knows how far it came.
      [this.news, this.isFailed] = ['all', true];
      this.deps.warn?.(err);
    }
    this.nextAt = Date.now() + (this.isFailed ? FAILED_MS : Math.max(PAUSE_MS, PAUSE_TIMES * (Date.now() - began)));
  }

  private *unlessStopped(work: Slices<void>): Slices<void> {
    while (!this.isStopped && !work.next().done) yield;
  }

  private *takeIn(): Slices<void> {
    const { store, found, people, device, hiddenGroups } = this.deps;
    const { list, kept, reviews } = found.work();
    if (!list) return;
    this.letGo();
    const [matters, { news }] = [this.matters(), this];
    this.news = new Set();
    const ids = news === 'all' ? (store.db.prepare('SELECT id FROM comms_items').all() as { id: string }[]).map(({ id }) => id) : [...news];
    const isNews = (id: string) => news === 'all' || news.has(id);
    const read = (id: string) => {
      const item = store.getCommsById(id);
      return item && talkOf(item);
    };
    yield* each(ids, (id) => this.notes.take(id, read(id), signsIn, (message) => this.log.of(message).length > 0), 5);
    const known: Known = { log: this.log, notes: this.notes, matters, read, threadOf: ({ thread, link }) => threadAt(thread!, link, device()).join(':') };
    const isOther = this.heldTo?.list !== list || this.heldTo.kept !== kept || this.heldTo.reviews !== reviews;
    const near = new Map<string, Talk>();
    const nearby = (id: string) => {
      const talk = near.get(id) ?? (isNews(id) ? undefined : this.near.get(id)) ?? read(id);
      if (talk) near.set(id, talk);
      return talk;
    };
    for (;;) {
      const { version } = this.log;
      const next = yield* holding(known, isOther ? [...this.notes.ids] : ids, isNews);
      if (matters.waits.length) yield* proposing({ ...known, read: nearby }, new Contacts(list, matters, people, hiddenGroups()), next, Date.now());
      this.letGo();
      // Meanwhile the person said something, or took a chat out.
      if (version !== this.log.version) continue;
      this.write(matters, next, isOther);
      break;
    }
    [this.near, this.heldTo] = [near, { list, kept, reviews }];
  }

  private write(matters: Matters, { put, drop }: News, isOther: boolean): void {
    // What stands in the log goes with its workstream, also when nothing is said about it any more.
    const abouts = new Set([...[...put.values()].map(({ about }) => about), ...(isOther ? this.log.matters.keys() : [])]);
    const others = [...abouts].flatMap((about) => {
      const now = matters.get(about);
      return now && !isDeepStrictEqual(now, this.log.matters.get(about)) ? [now] : [];
    });
    this.log.save({ put: put.values(), drop, matters: others });
    if (put.size || drop.size) this.deps.changed();
  }
}
