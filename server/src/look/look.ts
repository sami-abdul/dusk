import { sourceMessageId } from '../shown-text.js';
import { LONGEST_BROUGHT, type BroughtKind } from '@dusk/shared/types';
import { greeted, namesOf, passage, passedOn, theirParts } from '../asks/cited.js';
import type { Sentence, SentMessage } from '../asks/question.js';
import { hidesSomething, holdsMost, isMasked, loose, SentText, touches, wholeText } from '../asks/words.js';
import { withoutLinksAndKeys } from '../services/automation-llm.js';
import type { AtOnceAnswer } from '../services/ask-at-once.js';
import { MOST_HITS, NoLongerAgreed, PlaceUnread, ThreadWaits, type LookMessage, type LookPlace, type Writer } from './places.js';
import { stepQuestion, type Done, type Entry, type Need, type OpenedMessage, type StepAnswer } from './question.js';
import { cleanOf, HIDDEN, holdsWord, partWith, searchWords } from './words.js';

/** The ID of the thread among the places. */
export const THREAD = 'thread';

/** Words that a look found, as they stand in one message. */
export interface FoundPiece {
  what: BroughtKind;
  text: string;
  messageId: string | null;
  /** For reopening a shown text in this thread only. Never a message link. */
  shownId?: string;
  by: Writer;
  who: string | null;
  at: string | null;
  /** The place, the entry and its address. Null for the thread itself. */
  from: { id: string; place: string; title: string | null; url: string | null } | null;
}

export type LookEnd =
  /** `finished`: it can be sent as it stands. Else it only says what is to be asked or told. What goes to nobody else always is. */
  | { is: 'found'; finished: boolean; pieces: FoundPiece[] }
  /** `searched` and `unread` are names of places other than the thread. `incomplete` are opened entries of which a part could not be read. */
  /** The plan named lines that nobody could use, and came to no other end. Nobody can say that it is not there. */
  | { is: 'unclear' }
  | { is: 'not there'; searched: string[]; unread: string[]; incomplete: { entry: string; what: string }[] };

/** The look cannot go on now. The same one goes on later from where it stood. */
export class LookWaits extends Error {
  constructor(readonly why: string, readonly againMs: number | null = null, readonly pause?: ThreadWaits) { super(why); }
}

export type AskStep = (prompt: string, signal: AbortSignal) => Promise<AtOnceAnswer<StepAnswer>>;

const MOST = {
  /** Letters of one opened entry, and of those that one step brings. */
  opened: 6_000, step: 24_000,
  /** Letters of all opened entries together. Beyond that the oldest keep their beginning. */
  whole: 60_000, begun: 400,
  request: 9_000, steps: 4, open: 10, pieces: 3,
  /** A look ends after so many steps in a row that bring nothing new. */
  dry: 2,
  /** So often a place other than the thread is tried again before the card says that it could not be read. */
  tries: 3,
  /** So often a look comes back to a place that is still being read. The plan is asked again after each `news` of them, or when all is read. */
  returns: 60, news: 5,
};
/** Entries are counted from here on, so that a plan that takes the number of an entry for one of a line names no line by it. */
const FIRST_ENTRY = 5_001;
/** How long one read of a place may take. */
const PLACE_MS = 30_000;
/** A pause between two tries of a place that said nothing about when to come back. */
const AGAIN_MS = 2 * 60_000;

/** A place that is still being read, and what is looked for in it. `returns`: how often the look came back to it. */
interface Reading { place: LookPlace; finds: Set<string>; againMs: number; returns: number; hasNews: boolean }

/** A place that could not be read, and what it was asked for. While `isBroken`, nothing more is asked of it. */
interface Unread { place: LookPlace; tries: number; againMs: number | undefined; isBroken: boolean; notBefore: number; missed: Map<string, (signal: AbortSignal) => Promise<boolean>> }

/**
 * Looks for one thing that a request leaves out. The plan says what it wants to see, and this brings it, checks what the plan
 * says it found, and copies the words out of the messages itself. It holds all that it saw only as long as it lasts.
 */
export class Look {
  private readonly request: SentMessage;
  /** What it is for, as it may go out. */
  private readonly sought: Need;
  private readonly links: string[] = [];
  private readonly done: Done[] = [];
  /** By place and key. The number is the one that the plan knows the entry by. */
  private readonly entries = new Map<string, Entry>();
  /** By place, message and the part of a long one that was brought. */
  private readonly opened = new Map<string, OpenedMessage>();
  /** Opened messages that were cut to make room. The plan may open them again. */
  private readonly shortened = new Set<OpenedMessage>();
  private readonly unread = new Map<string, Unread>();
  private readonly reading = new Map<string, Reading>();
  /** Whether the look has nothing left to do but to wait for these. */
  private isResting = false;
  /** What a search of a place could not read, by the place's ID. */
  private readonly unsearched = new Map<string, string>();
  /** Messages of which later versions were looked for. */
  private readonly compared = new Set<string>();
  /** The newest passages that could be used. The card gets them when the plan comes to no better end. */
  private passed: { end: LookEnd; isSure: boolean } | null = null;
  /** The passages that the plan named, each once. */
  private readonly named = new Set<string>();
  /** The plan named lines that may hold it, and nobody can use them. */
  private isUnclear = false;
  private note: string | null = null;
  private dry = 0;
  private hasBegun = false;
  /** How often the plan was asked. */
  steps = 0;

  constructor(
    private readonly need: Need,
    request: { id: string; text: string; at: string | null },
    private readonly places: readonly LookPlace[],
    private readonly ask: AskStep,
    private readonly placeMs = PLACE_MS,
    /** Messages of the thread to open first: where it was found before, and what came since. */
    private readonly first: readonly string[] = [],
  ) {
    const safe = (words: string) => withoutLinksAndKeys(cleanOf(words, 'agent'));
    this.sought = { ...need, ask: safe(need.ask), quote: safe(need.quote) };
    const text = cleanOf(request.text, 'agent');
    this.request = { ...request, by: 'agent', text, sent: new SentText(text, this.links, MOST.request) };
  }

  /** Goes on until it has an end. Throws `LookWaits` when the plan or the thread cannot be read now. */
  async run(signal: AbortSignal): Promise<LookEnd> {
    const thread = this.places.find(({ id }) => id === THREAD);
    const release = thread?.prepare && await this.from(thread, thread.prepare, { name: 'prepare', read: async () => false }, signal);
    let finished = false;
    try {
      const end = await this.stepsOfLook(signal);
      finished = true;
      return end;
    } finally {
      release?.(finished);
    }
  }

  private async stepsOfLook(signal: AbortSignal): Promise<LookEnd> {
    if (!this.hasBegun) {
      await this.begin(signal);
      this.hasBegun = true;
    }
    const wasResting = this.isResting;
    const isNews = await this.readAgain(signal);
    if (wasResting && !(await this.readOn(signal)) && !isNews && !this.dropHidden()) return this.absent();
    this.isResting = false;
    for (;;) {
      signal.throwIfAborted();
      this.dropHidden();
      const { prompt, sentences } = stepQuestion({ need: this.sought, request: this.request, places: this.places, done: this.done, note: this.note, now: Date.now() });
      const said = await this.ask(prompt, signal);
      signal.throwIfAborted();
      if ('none' in said) {
        // Such an answer would most likely come again, so it counts as a step that brought nothing.
        if (said.none !== 'unusable') throw new LookWaits(said.why);
      }
      this.steps += 1;
      const answer: StepAnswer = 'data' in said ? said.data : { look: [], found: [], finished: false, state: 'looking' };
      const end = await this.take(answer, sentences, signal);
      if (!end) continue;
      if (!this.dropHidden()) return end;
      // The end can rest on something that went away while the plan was asked, so it is asked once more without that.
      this.passed = null;
    }
  }

  /**
   * Takes out what its place would not show any more, such as a chat that the person took out of Dusk meanwhile. Returns whether
   * something was there.
   */
  private dropHidden(): boolean {
    const known = new Map<string, boolean>();
    const isHidden = (place: LookPlace, key: string) => {
      const name = `${place.id}\n${key}`;
      if (!known.has(name)) known.set(name, place.mayShow?.(key) === false);
      return known.get(name)!;
    };
    let isAny = false;
    const without = <T>(all: T[], isGone: (one: T) => boolean): T[] => {
      const left = all.filter((one) => !isGone(one));
      isAny ||= left.length < all.length;
      return left;
    };
    for (const one of this.done) {
      if ('find' in one) one.hits = without(one.hits, ({ key }) => isHidden(one.place, key));
      else one.messages = without(one.messages, ({ entry }) => isHidden(entry.place, entry.key));
    }
    for (const [name, { entry }] of this.opened) if (isHidden(entry.place, entry.key)) this.opened.delete(name);
    if (isAny) [this.passed, this.dry, this.note] = [null, 0, 'Some of what was found may not be shown any more, and is gone.'];
    return isAny;
  }

  /** The first step is no matter of the plan: what the request names, and the words of the item in the thread. */
  private async begin(signal: AbortSignal): Promise<void> {
    const { ask, quote, to } = this.need;
    const words = [ask, quote, to].filter(Boolean).join(' ');
    for (const place of this.places) {
      const keys = [...new Set(place.named?.(words) ?? [])].slice(0, MOST.open);
      const entries = keys.map((key) => this.entry(place, key));
      if (entries.length) await this.open(entries, signal);
    }
    const thread = this.places.find(({ id }) => id === THREAD);
    if (thread && this.first.length) await this.open(this.first.slice(0, MOST.open).map((key) => this.entry(thread, key)), signal);
    if (thread) await this.search(thread, [to, wordsOf(this.sought.ask), this.need.what === 'link' && 'https'].filter(Boolean).join(' '), signal);
  }

  /** Does what a place could not do before. Returns whether that brought something new. */
  private async readAgain(signal: AbortSignal): Promise<boolean> {
    let isNews = false;
    const reading = [...this.reading.values()];
    for (const known of [...this.unread.values()]) {
      // The look can come back for another place before this one's time.
      if (this.isResting && Date.now() < known.notBefore) continue;
      known.isBroken = false;
      const missed = [...known.missed.values()];
      known.missed.clear();
      for (const read of missed) isNews = await read(signal) || isNews;
      if (!known.isBroken) this.unread.delete(known.place.id);
    }
    // What a place had brought before it was through, or before it went away, is still to be shown.
    isNews ||= reading.some(({ place, hasNews }) => hasNews && !this.reading.has(place.id));
    if (isNews) Object.assign(this, { dry: 0, note: 'A place that could not be read before was read now. See its new entries.' });
    return isNews;
  }

  /** Searches the places that were still being read for the same again. Returns whether there is something new for the plan. */
  private async readOn(signal: AbortSignal): Promise<boolean> {
    const all = [...this.reading.values()];
    for (const one of all) {
      one.returns += 1;
      for (const find of [...one.finds]) one.hasNews = await this.search(one.place, find, signal, true) || one.hasNews;
    }
    const ready = all.filter((one) => one.hasNews && (this.reading.get(one.place.id) !== one || one.returns % MOST.news === 0 || one.returns >= MOST.returns));
    for (const one of ready) one.hasNews = false;
    if (!ready.length) return false;
    this.dry = 0;
    this.note = `${ready.map(({ place }) => place.name).join(' and ')} had more to read. See its new entries.`;
    return true;
  }

  private async take({ look, found, finished, state }: StepAnswer, sentences: Sentence[], signal: AbortSignal): Promise<LookEnd | null> {
    const notes: string[] = [];
    const steps = look.filter(({ find, open }) => searchWords(find).length || open.length).slice(0, MOST.steps);
    const hasNamed = found.length > 0 && this.isNamedFirst(found, sentences);
    if (found.length) {
      const { end, isOpen, refused } = this.read(found, finished, sentences);
      if (end && (state === 'found' || !this.passed?.isSure)) this.passed = { end, isSure: state === 'found' };
      if (state === 'found' || !steps.length) {
        if (end && !isOpen) {
          if (!(await this.bringNewer(end, signal))) return end;
          return null;
        }
        notes.push(...refused);
      }
    }
    let isNew = await this.openNamed(found, sentences.length, notes, signal);
    for (const step of steps) isNew = await this.follow(step, notes, signal) || isNew;
    if (!steps.length) {
      const isDone = this.mayBeAbsent();
      if (isDone && state === 'not there' && !found.length) {
        // It took back what it had named on the way.
        if (!this.passed?.isSure) this.passed = null;
        return this.over(this.isUnclear, signal);
      }
      if (!isDone) {
        // Nobody can know yet that it is not there. What the plan left out is done for it, so it can judge by that.
        if (!notes.length) notes.push(this.opened.size ? 'Nobody can know that yet: you have searched for one set of words only.' : 'Nobody can know that yet: you have opened no entry.');
        isNew = await this.goOn(signal);
      } else if (!notes.length) notes.push('Name what you want next in look, or say "not there".');
    }
    if (!isNew && steps.length) notes.push('That brought nothing new.');
    for (const { place } of this.reading.values()) notes.push(`${place.name} is still being read, so it can have more later.`);
    for (const { place, isBroken } of this.unread.values()) if (isBroken) notes.push(`${place.name} cannot be read now.`);
    this.note = notes.join(' ') || null;
    this.dry = isNew || hasNamed ? 0 : this.dry + 1;
    return this.dry >= MOST.dry && (this.mayBeAbsent() || !(await this.goOn(signal))) ? this.over(this.isUnclear || found.length > 0, signal) : null;
  }

  /** The end of a look whose plan has no more to say. Null when something newer than what it had found has just come to light. */
  private async over(isUnclear: boolean, signal: AbortSignal): Promise<LookEnd | null> {
    if (this.passed) return await this.bringNewer(this.passed.end, signal) ? null : this.passed.end;
    return isUnclear ? { is: 'unclear' } : this.absent();
  }

  /** Whether one of these passages was not named before. Their numbers change, and their places in a message stay. */
  private isNamedFirst(found: StepAnswer['found'], sentences: readonly Sentence[]): boolean {
    const before = this.named.size;
    for (const { first, last } of found) {
      const [from, until] = [sentences[first - 1], sentences[last - 1]];
      if (from && until) this.named.add([from.message.id, from.span.start, until.message.id, until.span.end].join('\n'));
    }
    return this.named.size > before;
  }

  /** Opens entries whose own numbers the plan gave in place of the numbers of their lines. */
  private async openNamed(found: StepAnswer['found'], lines: number, notes: string[], signal: AbortSignal): Promise<boolean> {
    const named = [...this.entries.values()].filter(({ n }) => n > lines && found.some(({ first, last }) => first === n || last === n)).slice(0, MOST.open);
    if (!named.length) return false;
    notes.splice(0, notes.length, `${named.map(({ n }) => n).join(', ')} is the number of an entry and not of a line. It is opened. Name its lines by the numbers before "| ".`);
    return this.open(named, signal);
  }

  /**
   * A plan that found a text does not always look for a later one. Opens what came after it with most of its words, once for each text.
   * What was found counts then only when the plan names it, or a newer one, once more.
   */
  private async bringNewer(end: LookEnd, signal: AbortSignal): Promise<boolean> {
    let isNewer = false;
    for (const { text, messageId, shownId, at, from, what } of end.is === 'found' ? end.pieces : []) {
      const place = this.places.find(({ id }) => id === (from?.id ?? THREAD));
      const key = messageId ?? shownId;
      if (!place || !key || !at || what === 'link' || this.compared.has(key)) continue;
      const words = searchWords(text);
      // Another place than the thread is no reason to wait. What was found there stands.
      const read = <T>(what: (stop: AbortSignal) => Promise<T>) => this.from(place, what, { name: 'newer', read: async () => false }, signal);
      const answer = await read((stop) => place.search(words.join(' '), stop));
      if (!answer) continue;
      const holdsHalf = (one: string) => words.filter((word) => holdsWord(one, word)).length * 2 >= words.length;
      // Of a long entry only a part can have been shown, and the later version can stand in another one.
      const isShown = (key: string) => [...this.opened.values()].some(({ id, entry, text: all, sent }) => id === key && entry.place === place && (all.length <= MOST.opened || holdsHalf(sent.text)));
      const later = answer.hits.filter((hit) => hit.key !== this.request.id && hit.at !== null && Date.parse(hit.at) > Date.parse(at) && !isShown(hit.key)).slice(0, 5);
      for (const { key } of later) {
        const entry = (await read((stop) => place.open(key, stop)))?.find(({ id }) => id === key);
        if (entry && holdsHalf(entry.text)) isNewer = await this.open([this.entry(place, key)], signal, words) || isNewer;
      }
      this.compared.add(key);
    }
    if (isNewer) {
      this.note = 'A later entry says much the same. See whether it is a newer version or takes the older one back, and name the newest one that still counts.';
      [this.isUnclear, this.dry] = [true, 0];
    }
    return isNewer;
  }

  private get searches() {
    return this.done.filter((one) => 'find' in one);
  }

  /** Whether "not there" can be true: after two different searches and an opened entry, or when nothing holds any of the words. */
  private mayBeAbsent(): boolean {
    const { searches } = this;
    if (!searches.length) return false;
    return searches.every(({ hits, more }) => !hits.length && !more) ? new Set(searches.map(({ find }) => sameWords(find))).size > 1
      : [...this.opened.values()].some(({ incomplete }) => !incomplete) && new Set(searches.map(({ find }) => sameWords(find))).size > 1;
  }

  /** The end without anything. While another place is still being read or could not be, the look waits for it first. */
  private absent(): LookEnd {
    const reading = [...this.reading.values()].filter(({ place, returns }) => returns < MOST.returns && !this.unread.has(place.id));
    if (reading.length) {
      this.isResting = true;
      throw new LookWaits(`${reading[0].place.name} is still being read.`, Math.max(...reading.map(({ againMs }) => againMs)));
    }
    const waiting = [...this.unread.values()].filter(({ tries }) => tries < MOST.tries);
    if (waiting.length) {
      this.dry = 0;
      this.isResting = false;
      throw new LookWaits(`${waiting[0].place.name} could not be read.`, Math.max(...waiting.map(({ againMs, tries }) => againMs ?? AGAIN_MS * 5 ** (tries - 1))));
    }
    const others = this.places.filter(({ id }) => id !== THREAD);
    return {
      is: 'not there', unread: others.filter(({ id }) => this.unread.has(id)).map(({ name }) => name),
      incomplete: [...[...this.reading.values()].map(({ place }) => ({ entry: place.name, what: 'the older messages' })), ...[...this.unsearched].map(([id, what]) => ({ entry: id === THREAD ? 'this conversation' : this.places.find((place) => place.id === id)!.name, what })), ...new Map([...this.opened.values()].flatMap(({ entry, title, incomplete }) => (incomplete ? [[entry, { entry: title ?? (entry.place.id === THREAD ? 'this conversation' : entry.place.name), what: incomplete }] as const] : []))).values()].slice(0, 3),
      searched: others.filter(({ id }) => !this.unread.has(id) && this.done.some((one) => ('find' in one ? one.place.id === id : one.messages.some(({ entry }) => entry.place.id === id)))).map(({ name }) => name),
    };
  }

  /** The steps that "not there" needs and that the plan did not take. */
  private async goOn(signal: AbortSignal): Promise<boolean> {
    let isNew = false;
    if (![...this.opened.values()].some(({ incomplete }) => !incomplete)) {
      const seen = new Set([...this.opened.values()].map(({ entry }) => entry));
      const best = this.searches.flatMap(({ place, hits }) => hits.filter(({ key }) => !seen.has(this.entry(place, key))).slice(0, 3).map(({ key }) => this.entry(place, key)));
      isNew = await this.open(best.slice(0, 5), signal);
    }
    const tried = new Set(this.searches.map(({ find }) => sameWords(find)));
    const { to, ask, quote, what } = this.sought;
    const rarest = searchWords(wordsOf(`${quote} ${ask}`));
    // Where the item has only one word of its own, what somebody would call the thing is the other one.
    const other = [rarest.filter((word) => /\d/.test(word)).join(' '), to ?? '', rarest.filter((word) => !/\d/.test(word)).join(' '), ...rarest, what === 'link' ? 'https' : 'draft entwurf']
      .find((words) => words.trim() && !tried.has(sameWords(words)));
    const thread = this.places.find(({ id }) => id === THREAD) ?? this.places[0];
    if (tried.size < 2 && other && thread) isNew = await this.search(thread, other, signal) || isNew;
    return isNew;
  }

  private async follow({ find, in: where, open }: StepAnswer['look'][number], notes: string[], signal: AbortSignal): Promise<boolean> {
    let isNew = false;
    const words = find.trim().slice(0, 300);
    if (searchWords(words).length) {
      const wanted = where.trim().toLowerCase();
      const named = this.places.filter(({ id, name }) => id.toLowerCase() === wanted || name.toLowerCase() === wanted);
      for (const place of named.length ? named : this.places) isNew = await this.search(place, words, signal) || isNew;
    }
    const all = [...this.entries.values()];
    const wanted = [...new Set(open)].slice(0, MOST.open);
    const known = wanted.flatMap((n) => all.find((entry) => entry.n === n) ?? []);
    const unknown = wanted.filter((n) => !known.some((entry) => entry.n === n));
    if (unknown.length) notes.push(`There is no entry ${unknown.join(', ')}. Open only numbers that stand in "n".`);
    return (known.length > 0 && await this.open(known, signal)) || isNew;
  }

  private entry(place: LookPlace, key: string): Entry {
    const name = `${place.id}\n${key}`;
    const known = this.entries.get(name) ?? { n: FIRST_ENTRY + this.entries.size, place, key };
    this.entries.set(name, known);
    return known;
  }

  /** What a place answers, or null when it cannot be read. Then it is asked the same again later, by `again`. Without the thread the look waits. */
  private async from<T>(place: LookPlace, read: (signal: AbortSignal) => Promise<T>, again: { name: string; read: (signal: AbortSignal) => Promise<boolean> }, signal: AbortSignal): Promise<T | null> {
    const known = this.unread.get(place.id);
    if (known?.isBroken) {
      known.missed.set(again.name, again.read);
      return null;
    }
    try {
      return await inTime(read, signal, this.placeMs);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof NoLongerAgreed) throw error;
      const { why, againMs } = error instanceof PlaceUnread ? error : { why: `${place.name} could not be read.`, againMs: undefined };
      if (place.id === THREAD) throw new LookWaits(why, againMs ?? null, error instanceof ThreadWaits ? error : undefined);
      const now = known ?? { place, tries: 0, againMs, isBroken: true, notBefore: 0, missed: new Map() };
      this.unread.set(place.id, Object.assign(now, { tries: now.tries + 1, againMs, isBroken: true, notBefore: Date.now() + (againMs ?? AGAIN_MS) }));
      now.missed.set(again.name, again.read);
      // One that fails again and again is no place that is still being read.
      if (now.tries >= MOST.tries) this.reading.delete(place.id);
      return null;
    }
  }

  /** Returns whether it brought an entry that the look has not seen. */
  private async search(place: LookPlace, find: string, signal: AbortSignal, isMore = false): Promise<boolean> {
    const isKnown = (key: string) => this.entries.has(`${place.id}\n${key}`);
    const answer = await this.from(place, (stop) => place.search(find, stop), { name: `find ${find}`, read: (stop) => this.search(place, find, stop, isMore) }, signal);
    if (!answer) return false;
    this.heard(place, find, answer.againMs);
    if (answer.incomplete) this.unsearched.set(place.id, answer.incomplete);
    const hits = answer.hits.filter(({ key }) => key !== this.request.id).slice(0, MOST_HITS);
    const isNew = hits.some(({ key }) => !isKnown(key));
    const before = this.done.findIndex((one) => 'find' in one && one.place === place && sameWords(one.find) === sameWords(find));
    // What was found while less of the place was read is in the new answer too.
    if (isMore && before >= 0) this.done.splice(before, 1);
    this.done.push({
      find, place, heldBy: answer.heldBy, more: answer.more,
      hits: hits.map((hit) => ({
        ...hit, n: this.entry(place, hit.key).n, title: hit.title && withoutLinksAndKeys(cleanOf(hit.title, hit.by)).slice(0, 160),
        around: withoutLinksAndKeys(cleanOf(hit.around, hit.by)).slice(0, 300),
      })),
    });
    return isNew && (isMore || before < 0);
  }

  /** Remembers that a place has more to say of these words later, or that it has said all. */
  private heard(place: LookPlace, find: string, againMs: number | undefined): void {
    const known = this.reading.get(place.id);
    if (againMs !== undefined) {
      const now = known ?? { place, finds: new Set<string>(), againMs, returns: 0, hasNews: false };
      now.finds.add(find);
      this.reading.set(place.id, Object.assign(now, { againMs }));
    } else if (known?.finds.delete(find) && !known.finds.size) this.reading.delete(place.id);
  }

  /** Of a long entry it brings the part with most of `words`, else of the newest search, and with each more opening another part. */
  private async open(entries: readonly Entry[], signal: AbortSignal, words?: readonly string[]): Promise<boolean> {
    let left = MOST.step;
    let isNew = false;
    const messages: OpenedMessage[] = [];
    /** Without those that had no room or could not be read, so that the plan can ask for them again. */
    const opened: number[] = [];
    for (const entry of entries) {
      if (left <= 0) break;
      const read = await this.from(entry.place, (stop) => entry.place.open(entry.key, stop), { name: `open ${entry.key}`, read: (stop) => this.open([entry], stop, words) }, signal);
      let isWhole = read !== null;
      for (const one of read ?? []) {
        const text = cleanOf(one.text, one.by);
        const middle = this.middleOf(text, [...this.opened.values()].filter((other) => other.id === one.id && other.entry.place === entry.place && !this.shortened.has(other)), words);
        const name = `${entry.place.id}\n${one.id}\n${middle ?? ''}`;
        const known = this.opened.get(name);
        if (one.id === this.request.id || !one.text.trim() || (known && !this.shortened.has(known)) || messages.some(({ id }) => id === one.id)) continue;
        if (left <= 0) {
          isWhole = false;
          continue;
        }
        const message = this.asSent({ ...one, text }, entry, middle);
        left -= message.sent.text.length;
        // One that comes back in full is worth reading, but two of them that push each other out would go on forever.
        if (known) this.shortened.delete(known);
        else isNew = true;
        this.opened.set(name, message);
        messages.push(message);
      }
      if (isWhole) opened.push(entry.n);
    }
    if (!messages.length) return false;
    // What was found before this can be out of date by it, so the plan has to name it once more.
    if (this.passed) [this.passed, this.isUnclear] = [null, true];
    this.done.push({ opened, messages });
    this.makeRoom();
    return isNew;
  }

  /** The part of a long entry that a look is after. Without it, such an entry shows only its start and its end. */
  private middleOf(text: string, seen: readonly OpenedMessage[], words: readonly string[] | undefined = this.searches.map(({ find }) => searchWords(find)).findLast((all) => all.some((word) => holdsWord(text, word)))): number | undefined {
    return text.length > MOST.opened ? partWith(text, words ?? [], MOST.opened / 2, seen.map(({ middle }) => middle)) : undefined;
  }

  private asSent({ id, by, who, at, text, title, url, incomplete }: LookMessage, entry: Entry, middle?: number): OpenedMessage {
    // In the thread each message is an entry, also one that came along with another.
    const own = entry.place.id === THREAD ? this.entry(entry.place, id) : entry;
    return { id, by, who, at, text, title: title && withoutLinksAndKeys(cleanOf(title, by)).slice(0, 160), url, ...(incomplete && { incomplete: withoutLinksAndKeys(cleanOf(incomplete, 'other')).slice(0, 120) }), entry: own, middle, sent: new SentText(text, this.links, MOST.opened, middle) };
  }

  private makeRoom(): void {
    const all = this.done.flatMap((one) => ('messages' in one ? one.messages : []));
    let size = all.reduce((sum, { sent }) => sum + sent.text.length, 0);
    for (const message of all) {
      if (size <= MOST.whole) return;
      const before = message.sent.text.length;
      if (before <= MOST.begun) continue;
      this.shortened.add(message);
      message.sent = new SentText(message.text, this.links, MOST.begun - 20);
      size -= before - message.sent.text.length;
    }
  }

  // ---- What the plan says it found ----

  /** Each passage by itself. `isOpen`: the plan can still repair one of them, so what passed is no end yet. */
  private read(found: StepAnswer['found'], finished: boolean, sentences: readonly Sentence[]): { end: LookEnd | null; isOpen: boolean; refused: string[] } {
    const pieces: FoundPiece[] = [];
    const byId = new Map<string, FoundPiece>();
    const refused = new Set<string>();
    const { isOutbound, to } = this.need;
    let isFinished = finished || !isOutbound;
    let isOpen = false;
    /** Something is missing of what the plan found, so what is left is no finished text. */
    const lacks = (why: string, canRepair: boolean) => {
      refused.add(why);
      isFinished &&= !isOutbound;
      isOpen ||= canRepair;
      this.isUnclear = true;
    };
    const unusable: number[] = [];
    for (const one of joined(found, sentences)) {
      const [from, until] = [sentences[one.first - 1], sentences[one.last - 1]];
      if (!from || !until) {
        refused.add('Those line numbers are not there.');
        continue;
      }
      if (from.message.id === this.request.id) {
        refused.add('Those lines are the request itself. They only speak of it. Look for the text itself.');
        continue;
      }
      if (from.message !== until.message) {
        refused.add('A passage has to stand in one message. Give one for each message.');
        isOpen = true;
        continue;
      }
      const message = from.message as OpenedMessage;
      const linesOf = (first: number, last: number) => message.text.slice(sentences[first - 1].span.start, sentences[last - 1].span.end);
      if (this.hasUnread(message, from.span.start, until.span.end)) {
        lacks('Between those lines stands [...], and nobody has read that part. Open the entry again until you have read all of it, then name the first and the last line.', true);
        continue;
      }
      const isHidden = (n: number) => this.need.what !== 'link' && (isMasked(linesOf(n, n)) || linesOf(n, n).includes(HIDDEN));
      const numbers = Array.from({ length: one.last - one.first + 1 }, (_, at) => one.first + at);
      const hidden = numbers.filter(isHidden);
      if (hidden.length) isFinished &&= !isOutbound;
      unusable.push(...hidden);
      const parts = numbers.reduce<{ first: number; last: number }[]>((all, n) => {
        if (isHidden(n)) return all;
        const before = all.at(-1);
        if (before?.last === n - 1) before.last = n;
        else all.push({ first: n, last: n });
        return all;
      }, []).filter(({ first, last }) => !hidden.length || !isHeading(linesOf(first, last)));
      for (const { first, last } of parts) {
        const spans = sentences.slice(first - 1, last).map(({ span }) => span);
        const words = linesOf(first, last);
        const isOthers = message.by === 'other' || isReportedIn(message.text, spans);
        if (isOthers && isOutbound) {
          refused.add('Somebody else wrote those lines. A text that goes out for the person is by them or their agent.');
          continue;
        }
        if (this.onlySpeaks(words)) {
          refused.add('Those lines only speak of it. Look for the text itself.');
          continue;
        }
        const other = isOutbound && to ? otherReader(message.text, spans[0].start, spans.at(-1)!.end, to) : null;
        if (other === 'greeted') {
          refused.add(`Those lines greet somebody else than ${to}. Look for the text for ${to}.`);
          this.isUnclear = true;
          continue;
        }
        const link = this.need.what === 'link' ? this.linkIn(words) : null;
        if (this.need.what === 'link' && !link) {
          refused.add('Those lines hold no link, or more than one. Name the line with the one that is meant.');
          isOpen = true;
          continue;
        }
        isFinished &&= !(isOutbound && (isOthers || other !== null || tellsTheAgent(words, to)));
        const text = link ?? ((isFinished && !isOthers && passage(message.text, spans, false, to ?? '')) || wholeText(words));
        if (!text || text.length > LONGEST_BROUGHT) {
          lacks('That is too long for a card. Name only the lines of the text itself.', true);
          continue;
        }
        if (link && hidesSomething(link)) {
          lacks('A part of that link was left out before it came here, so nobody can use it.', false);
          continue;
        }
        const { entry: { place }, title, url, who, by, at, id } = message;
        const from_ = place.id === THREAD ? null : { id: place.id, place: place.name, title, url: safeUrl(url) };
        const same = byId.get(id);
        if (same && !link) same.text += `\n${text}`;
        else {
          const messageId = from_ ? id : sourceMessageId(id);
          const piece: FoundPiece = { what: this.need.what, text, messageId, ...(messageId === null && { shownId: id }), by: isOthers ? 'other' : by, who, at, from: from_ };
          pieces.push(piece);
          byId.set(id, piece);
        }
      }
    }
    if (unusable.length) lacks(`A part of ${unusable.length > 1 ? 'lines' : 'line'} ${unusable.join(', ')} was left out before it came here, so nobody can use ${unusable.length > 1 ? 'them' : 'it'}.`, false);
    if (pieces.length > MOST.pieces) lacks('Those are too many places. Take the newest version that still counts.', true);
    // Words out of two messages are two texts, or none.
    if (pieces.length > 1) isFinished &&= !isOutbound;
    const end: LookEnd | null = !pieces.length || pieces.length > MOST.pieces ? null : {
      is: 'found', finished: isFinished,
      // A link that somebody else wrote is shown as their words, and nothing opens it.
      pieces: pieces.map((one) => ({ ...one, what: isOutbound ? (isFinished ? 'message' : 'text') : one.what === 'message' || (one.by === 'other' && one.what === 'link') ? 'text' : one.what })),
    };
    return { end, isOpen, refused: [...refused] };
  }

  /** Whether a passage goes over a part of its message that no opening has shown. */
  private hasUnread({ id, text, entry }: OpenedMessage, start: number, end: number): boolean {
    const views = [...this.opened.values()].filter((one) => one.id === id && one.entry.place === entry.place);
    const left = views.reduce((parts, { sent }) => parts.flatMap((part) => sent.gaps.flatMap((gap) => {
      const both = { start: Math.max(part.start, gap.start), end: Math.min(part.end, gap.end) };
      return both.start < both.end ? [both] : [];
    })), [{ start, end }]);
    return left.some((part) => text.slice(part.start, part.end).trim() !== '');
  }

  /** Whether these lines say no more than the request does, such as "Send Kim the questions from both tickets". */
  private onlySpeaks(words: string): boolean {
    const { quote, ask } = this.need;
    return words.length < 240 && [quote, ask, `${quote} ${ask}`].some((asked) => holdsMost(asked, words) || loose(asked).text.includes(loose(words).text));
  }

  private linkIn(words: string): string | null {
    const held = this.links.filter((link) => words.includes(link));
    // A longer address holds a shorter one.
    const own = held.filter((link) => !held.some((other) => other !== link && other.includes(link)));
    return own.length === 1 ? own[0] : null;
  }
}

/** Words that only name what follows, such as "## Kim", "**For Kim**" or "For Kim:". */
const isHeading = (words: string) => words.split('\n').every((line) => !/\p{L}/u.test(line) || /^\s*(?:#{1,6}\s|(\*\*|__).+\1:?\s*$)|:[*_\s]*$/.test(line));

/** The words of an item to search for, without the marks for what was left out of it. */
const wordsOf = (words: string) => words.replaceAll('[link]', ' ').replaceAll(HIDDEN, ' ');

/** The name of a search. The same words in another order are the same search. */
const sameWords = (find: string) => searchWords(find).sort().join(' ');

const isReportedIn = (text: string, spans: readonly { start: number; end: number }[]): boolean => {
  const { reported, doubtful } = theirParts(text);
  return spans.some((one) => [...reported, ...doubtful, ...passedOn(text)].some((part) => touches(part, one)));
};

/** Whether these lines greet somebody else than `to`, or stand below such a greeting with nothing about `to` in between. */
function otherReader(text: string, start: number, end: number, to: string): 'greeted' | 'below' | null {
  const { first, last: surname } = namesOf(to);
  const isOther = ({ name, isLast }: { name: string; isLast: boolean }) => name !== (isLast ? surname : first);
  if (greeted(text.slice(start, end)).some(isOther)) return 'greeted';
  const last = greeted(text.slice(0, start)).at(-1);
  return last && isOther(last) && !holdsWord(text.slice(last.at, start), first) ? 'below' : null;
}

/** "WEB-63: ask Kim what runs in production" is an order to the agent, and no text that could go to Kim. */
function tellsTheAgent(words: string, to: string | null): boolean {
  const name = to && loose(to).text.split(' ')[0].replace(/[^\p{L}\p{N}]/gu, '');
  return Boolean(name) && new RegExp(String.raw`(?<!\p{L})(?:ask|tell|send|write|remind|let|inform|frage?|sage?|schreibe?)(?: to)? ${name}(?!\p{L})`, 'iu').test(loose(words).text);
}

/** Passages in their order, with the ones that follow each other in one message as one. */
function joined(found: StepAnswer['found'], sentences: readonly Sentence[]): StepAnswer['found'] {
  const all = found.map(({ first, last }) => ({ first: Math.min(first, last), last: Math.max(first, last) })).sort((a, b) => a.first - b.first);
  return all.reduce<StepAnswer['found']>((parts, one) => {
    const before = parts.at(-1);
    if (before && one.first <= before.last + 1 && sentences[one.first - 1]?.message === sentences[before.first - 1]?.message) before.last = Math.max(before.last, one.last);
    else parts.push({ ...one });
    return parts;
  }, []);
}

const safeUrl = (url: string | null): string | null => (url && URL.canParse(url) && new URL(url).protocol === 'https:' ? url : null);

/** A read that ends with its time, also when the place takes no notice of the signal. */
async function inTime<T>(read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal, ms: number): Promise<T> {
  const own = new AbortController();
  const stop = AbortSignal.any([signal, own.signal]);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([read(stop), new Promise<never>((_, reject) => {
      stop.addEventListener('abort', () => reject(new Error('The place took too long.')), { once: true });
      timer = setTimeout(() => own.abort(), ms);
    })]);
  } finally {
    clearTimeout(timer);
    // What still runs beside a part that failed asks nothing more.
    own.abort();
  }
}
