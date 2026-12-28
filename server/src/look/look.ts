import { LONGEST_BROUGHT, type BroughtKind } from '@dusk/shared/types';
import { passage, theirParts } from '../asks/cited.js';
import type { Sentence, SentMessage } from '../asks/question.js';
import { hidesSomething, holdsMost, isMasked, loose, SentText, touches, wholeText } from '../asks/words.js';
import { withoutLinksAndKeys } from '../services/automation-llm.js';
import type { AtOnceAnswer } from '../services/ask-at-once.js';
import { MOST_HITS, NoLongerAgreed, PlaceUnread, type LookMessage, type LookPlace, type Writer } from './places.js';
import { stepQuestion, type Done, type Entry, type Need, type OpenedMessage, type StepAnswer } from './question.js';
import { cleanOf, holdsWord, partWith, searchWords } from './words.js';

/** The ID of the thread among the places. */
export const THREAD = 'thread';

/** Words that a look found, as they stand in one message. */
export interface FoundPiece {
  what: BroughtKind;
  text: string;
  messageId: string;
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
  | { is: 'not there'; searched: string[]; unread: string[]; incomplete: { entry: string; what: string }[] };

/** The look cannot go on now. The same one goes on later from where it stood. */
export class LookWaits extends Error {
  constructor(readonly why: string, readonly againMs: number | null = null) { super(why); }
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
  /** Messages of which later versions were looked for. */
  private readonly compared = new Set<string>();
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
  ) {
    const text = cleanOf(request.text, 'agent');
    this.request = { ...request, by: 'agent', text, sent: new SentText(text, this.links, MOST.request) };
  }

  /** Goes on until it has an end. Throws `LookWaits` when the plan or the thread cannot be read now. */
  async run(signal: AbortSignal): Promise<LookEnd> {
    if (!this.hasBegun) {
      await this.begin(signal);
      this.hasBegun = true;
    }
    const wasResting = this.isResting;
    const isNews = await this.readAgain(signal);
    if (wasResting && !(await this.readOn(signal)) && !isNews) return this.absent();
    this.isResting = false;
    for (;;) {
      signal.throwIfAborted();
      const { prompt, sentences } = stepQuestion({ need: this.need, request: this.request, places: this.places, done: this.done, note: this.note, now: Date.now() });
      const said = await this.ask(prompt, signal);
      signal.throwIfAborted();
      if ('none' in said) {
        // Such an answer would most likely come again, so it counts as a step that brought nothing.
        if (said.none !== 'unusable') throw new LookWaits(said.why);
      }
      this.steps += 1;
      const answer: StepAnswer = 'data' in said ? said.data : { look: [], found: [], finished: false, state: 'looking' };
      const end = await this.take(answer, sentences, signal);
      if (end) return end;
    }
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
    if (thread) await this.search(thread, [to, ask, this.need.what === 'link' && 'https'].filter(Boolean).join(' '), signal);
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
    const steps = look.filter(({ find, open }) => find.trim() || open.length).slice(0, MOST.steps);
    if (found.length && (state === 'found' || !steps.length)) {
      const read = this.read(found, finished, sentences);
      if ('end' in read && !(await this.bringNewer(read.end, signal))) return read.end;
      notes.push('refused' in read ? read.refused : 'A later entry says much the same. See whether it is a newer version, and take the newest one that still counts.');
      if ('end' in read) {
        this.note = notes[0];
        this.dry = 0;
        return null;
      }
    }
    let isNew = await this.openNamed(found, sentences.length, notes, signal);
    for (const step of steps) isNew = await this.follow(step, notes, signal) || isNew;
    if (!steps.length) {
      const isDone = this.mayBeAbsent();
      if (isDone && state === 'not there' && !found.length) return this.absent();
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
    this.dry = isNew ? 0 : this.dry + 1;
    return this.dry >= MOST.dry && (this.mayBeAbsent() || !(await this.goOn(signal))) ? this.absent() : null;
  }

  /** Opens entries whose own numbers the plan gave in place of the numbers of their lines. */
  private async openNamed(found: StepAnswer['found'], lines: number, notes: string[], signal: AbortSignal): Promise<boolean> {
    const named = [...this.entries.values()].filter(({ n }) => n > lines && found.some(({ first, last }) => first === n || last === n)).slice(0, MOST.open);
    if (!named.length) return false;
    notes.splice(0, notes.length, `${named.map(({ n }) => n).join(', ')} is the number of an entry and not of a line. It is opened. Name its lines by the numbers before "| ".`);
    return this.open(named, signal);
  }

  /** A plan that found a text does not always look for a later one. Opens what came after it with most of its words, once for each text. */
  private async bringNewer(end: LookEnd, signal: AbortSignal): Promise<boolean> {
    let isNewer = false;
    for (const { text, messageId, at, from, what } of end.is === 'found' ? end.pieces : []) {
      const place = this.places.find(({ id }) => id === (from?.id ?? THREAD));
      if (!place || !at || what === 'link' || this.compared.has(messageId)) continue;
      this.compared.add(messageId);
      const words = searchWords(text);
      try {
        const { hits } = await inTime((stop) => place.search(words.join(' '), stop), signal, this.placeMs);
        const later = hits.filter((hit) => hit.key !== this.request.id && hit.at !== null && Date.parse(hit.at) > Date.parse(at) && ![...this.opened.values()].some(({ id, entry }) => id === hit.key && entry.place === place)).slice(0, 5);
        for (const { key } of later) {
          const entry = (await inTime((stop) => place.open(key, stop), signal, this.placeMs)).find(({ id }) => id === key);
          if (entry && words.filter((word) => holdsWord(entry.text, word)).length * 2 >= words.length) isNewer = await this.open([this.entry(place, key)], signal, words) || isNewer;
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof NoLongerAgreed) throw error;
        // What was found stands, also when nobody can say now whether something came after it.
      }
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
      incomplete: [...[...this.reading.values()].map(({ place }) => ({ entry: place.name, what: 'the older messages' })), ...new Map([...this.opened.values()].flatMap(({ entry, title, incomplete }) => (incomplete ? [[entry, { entry: title ?? (entry.place.id === THREAD ? 'this conversation' : entry.place.name), what: incomplete }] as const] : []))).values()].slice(0, 3),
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
    const { to, ask, quote } = this.need;
    const rarest = searchWords(`${quote} ${ask}`);
    const other = [rarest.filter((word) => /\d/.test(word)).join(' '), to ?? '', rarest.filter((word) => !/\d/.test(word)).join(' '), ...rarest]
      .find((words) => words.trim() && !tried.has(sameWords(words)));
    const thread = this.places.find(({ id }) => id === THREAD) ?? this.places[0];
    if (tried.size < 2 && other && thread) isNew = await this.search(thread, other, signal) || isNew;
    return isNew;
  }

  private async follow({ find, in: where, open }: StepAnswer['look'][number], notes: string[], signal: AbortSignal): Promise<boolean> {
    let isNew = false;
    const words = find.trim().slice(0, 300);
    if (words) {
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
      if (place.id === THREAD) throw new LookWaits(why, againMs ?? null);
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
    this.done.push({ opened, messages });
    this.makeRoom();
    return isNew;
  }

  /** The part of a long entry that a look is after. Without it, such an entry shows only its start and its end. */
  private middleOf(text: string, seen: readonly OpenedMessage[], words: readonly string[] | undefined = this.searches.map(({ find }) => searchWords(find)).findLast((all) => all.some((word) => holdsWord(text, word)))): number | undefined {
    return words && text.length > MOST.opened ? partWith(text, words, MOST.opened / 2, seen.map(({ middle }) => middle)) : undefined;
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

  private read(found: StepAnswer['found'], finished: boolean, sentences: readonly Sentence[]): { end: LookEnd } | { refused: string } {
    const pieces: FoundPiece[] = [];
    const { isOutbound, to } = this.need;
    let isFinished = finished || !isOutbound;
    for (const { first, last } of joined(found, sentences)) {
      const [from, until] = [sentences[first - 1], sentences[last - 1]];
      if (!from || !until) return { refused: 'Those line numbers are not there.' };
      if (from.message.id === this.request.id) return { refused: 'Those lines are the request itself. They only speak of it. Look for the text itself.' };
      if (from.message !== until.message) return { refused: 'A passage has to stand in one message. Give one for each message.' };
      const message = from.message as OpenedMessage;
      const spans = sentences.slice(first - 1, last).map(({ span }) => span);
      const words = message.text.slice(spans[0].start, spans.at(-1)!.end);
      const isOthers = message.by === 'other' || isReportedIn(message.text, spans);
      if (isOthers && isOutbound) return { refused: 'Somebody else wrote those lines. A text that goes out for the person is by them or their agent.' };
      if (this.onlySpeaks(words)) return { refused: 'Those lines only speak of it. Look for the text itself.' };
      const link = this.need.what === 'link' ? this.linkIn(words) : null;
      if (this.need.what === 'link' && !link) return { refused: 'Those lines hold no link, or more than one. Name the line with the one that is meant.' };
      isFinished &&= !(isOutbound && (isOthers || tellsTheAgent(words, to)));
      const text = link ?? ((isFinished && !isOthers && passage(message.text, spans, false, to ?? '')) || wholeText(words));
      if (!text || text.length > LONGEST_BROUGHT) return { refused: 'That is too long for a card. Name only the lines of the text itself.' };
      if (isMasked(text) || text.includes('[redacted]') || (link && hidesSomething(link))) return { refused: 'A part of those lines was left out before they came here, so nobody can use them.' };
      const { entry: { place }, title, url, who, by, at, id } = message;
      const from_ = place.id === THREAD ? null : { id: place.id, place: place.name, title, url: safeUrl(url) };
      const same = pieces.find(({ messageId }) => messageId === id);
      if (same && !link) same.text += `\n${text}`;
      else pieces.push({ what: this.need.what, text, messageId: id, by: isOthers ? 'other' : by, who, at, from: from_ });
    }
    if (!pieces.length) return { refused: 'Those line numbers are not there.' };
    if (pieces.length > MOST.pieces) return { refused: 'Those are too many places. Take the newest version that still counts.' };
    return {
      end: {
        is: 'found', finished: isFinished,
        // A link that somebody else wrote is shown as their words, and nothing opens it.
        pieces: pieces.map((one) => ({ ...one, what: isOutbound ? (isFinished ? 'message' : 'text') : one.what === 'message' || (one.by === 'other' && one.what === 'link') ? 'text' : one.what })),
      },
    };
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

/** The name of a search. The same words in another order are the same search. */
const sameWords = (find: string) => searchWords(find).sort().join(' ');

const isReportedIn = (text: string, spans: readonly { start: number; end: number }[]): boolean => {
  const { reported, doubtful } = theirParts(text);
  return spans.some((one) => [...reported, ...doubtful].some((part) => touches(part, one)));
};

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
  }
}
