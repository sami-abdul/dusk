import crypto from 'node:crypto';
import { cutText } from '../long-texts.js';
import { offsetMinutesIn } from '../onboarding/quiet-hours.js';
import type { NotAsked } from '../services/ask-at-once.js';
import { clockAt } from '../person-words.js';
import { NO_START, NOT_STARTED, withoutLinksAndKeys } from '../services/automation-llm.js';
import type { Store } from '../db.js';
import { MAINTENANCE_CHANGES_MAX, yesOrNoIn } from '@dusk/shared';
import type {
  MaintenanceAgent as StartedAgent, MaintenanceAnswer, MaintenanceChange, MaintenanceChat, MaintenancePlan, MaintenancePrevious, MaintenanceQuestion, MaintenanceSay,
  MaintenanceThing, MaintenanceUndo, MaintenanceWords,
} from '../types.js';
import { Conversation, type Turn, type Work } from './conversation.js';
import type { Hand, Named, Outcome, Thing } from './hand.js';
import { Marks } from './marks.js';
import { maintenancePrompt, meantBy, ROUNDS, type Meant, type Reading, type Step } from './question.js';

/** How much of the chat goes along with the next words. */
const BEFORE = 8;
/** How often a question is made anew because the person changed something that it was made from. */
const ANEW = 3;
/** Of many things that a yes is asked for, so many are named for each kind of change. */
const NAMED = 8;
/** So much of its first words names a chat in the list. */
const FIRST_CHARS = 160;
/** For so long a deleted chat can come back. A notice with Undo can stand longer than usual while a pointer rests on it. */
const UNDO_MS = 60_000;

const YES = 'yes';
const NO = 'no';
const WRONG = 'Something went wrong here. The log has more.';
const NOTHING = 'I could make nothing of that. Say it in other words.';
const PRESSED_ELSEWHERE = 'This question has its answer by now.';
const UNREAD = 'This page did not show the task when you answered. Read it and answer again. Load the page again if it is not there.';
const UNSEEN = 'This page did not show the question when you answered. Read it and answer again. Load the page again if it is not there.';
const OTHER_CHAT = 'This question stands in another chat. Answer it there.';
const DELETED = 'The chat that you wrote this in was deleted.';
const GONE = 'This chat was deleted.';
/** Stands where something of a hidden group could be named. */
const LEFT_OUT = 'Left out while a group is hidden.';

export interface MaintenanceDeps {
  store: Store;
  hands: readonly Hand[];
  /** One question to the plan that the person picked. `isRight` is asked right before it goes out. */
  ask: (question: { key: string; prompt: string; signal: AbortSignal; isRight: () => boolean }) => Promise<{ data: Reading } | NotAsked>;
  plan: () => MaintenancePlan;
  /** The groups that are hidden now, always in the same order. A question that was made before they changed does not go out. */
  hidden: () => readonly string[];
  examples: () => string[];
  /** Starts an agent with tools, once for each ID. Says why none started. */
  start: (request: { id: string; words: string; task: string; about: MaintenanceThing | null }) => Promise<{ refused: string } | { title: string }>;
  /** How the agents of an answer stand now. */
  started: (answerId: string) => StartedAgent[];
  /** The words of these answers are gone for good, so what was kept of their agents goes too. The agents themselves go on. */
  forget: (answerIds: readonly string[]) => void;
  /** Something in the app was changed, so open windows need to hear of it. */
  changed: () => void;
  /** The open chat or the list of the others is another one now. */
  told: (revision: number) => void;
  log: (error: unknown) => void;
}

/** Why nothing was taken. The words stay in the box then. */
export interface NotTaken {
  refused: string;
  /** The chat that was meant is deleted, so another try cannot help. */
  gone?: true;
}

/** What is hidden at one moment. */
interface Sight {
  groups: readonly string[];
  /** Whether a thing stands in one of these groups. */
  isOut: (thing: Thing) => boolean;
}

const isPromise = <T>(value: T | Promise<T>): value is Promise<T> => value instanceof Promise;
/** What the person may read of an error: the words of a refusal, and no more of a fault. */
const whyNot = (error: unknown) => {
  const { statusCode } = error as { statusCode?: number };
  return statusCode && statusCode < 500 ? (error as Error).message : null;
};

/**
 * The maintenance agent: takes the person's words, asks their plan what these want, and does it through the hands. One
 * message after the other, each once. What it says about a change comes from the hand that did it, and never from the plan.
 */
export class MaintenanceAgent {
  readonly talk: Conversation;
  private readonly hands = new Map<string, Hand>();
  private readonly can: Record<string, string> = {};
  private going: { answer: string; stop: AbortController } | null = null;
  private closed = false;
  private last: string | null = null;
  /** What takes the words of a deleted chat, by its ID. */
  private readonly purges = new Map<string, NodeJS.Timeout>();

  constructor(private readonly deps: MaintenanceDeps) {
    this.talk = new Conversation(deps.store);
    for (const hand of deps.hands) {
      for (const [name, what] of Object.entries(hand.can)) {
        if (this.hands.has(name)) throw new Error(`Two hands of the maintenance agent can ${name}`);
        this.hands.set(name, hand);
        this.can[name] = what;
      }
    }
  }

  /** Goes on with what a stop of the server left open. */
  start(): void {
    this.purge();
    this.next();
  }

  close(): void {
    this.closed = true;
    this.going?.stop.abort();
    for (const timer of this.purges.values()) clearTimeout(timer);
    if (this.purges.size) this.purge();
  }

  /** The open chat. With it goes what became of these words of the page's, where they stand in another one. */
  chat(asked: readonly string[] = []): MaintenanceChat {
    const [turns, sight] = [this.talk.turns(this.talk.id), this.sight()];
    const elsewhere = asked.flatMap((id) => {
      const turn = this.talk.turnOf(id);
      return turn && turn.chat !== this.talk.id ? [{ chat: turn.chat, answer: this.seen(turn, sight)[1] }] : [];
    });
    return {
      id: this.talk.id,
      revision: this.talk.revision,
      messages: turns.flatMap((turn) => this.seen(turn, sight)),
      plan: this.deps.plan(),
      examples: turns.length ? [] : this.deps.examples(),
      previous: this.talk.hasOthers(),
      ...(elsewhere.length > 0 && { elsewhere }),
    };
  }

  /** The other chats, each as far as it may be told of now. */
  previous(): MaintenancePrevious {
    const sight = this.sight();
    // Nobody can be asked anything in words that are left out.
    const asks = (chat: string) => { const turn = sight.groups.length ? this.talk.asking(chat) : null; return !turn || this.seen(turn, sight)[1].question !== null; };
    return {
      revision: this.talk.revision,
      chats: this.talk.others().map((one) => ({
        id: one.id, at: one.at,
        text: cutText(this.wordsSeen(one.first, sight).text.replace(/\s+/g, ' ').trim(), FIRST_CHARS),
        state: one.works ? 'works' : one.asks && asks(one.id) ? 'asks' : null,
      })),
    };
  }

  // ---- What is hidden ----

  private sight(): Sight {
    const groups = this.deps.hidden();
    const looks = groups.length ? this.deps.hands.flatMap((hand) => hand.hidden?.() ?? []) : [];
    return { groups, isOut: (thing) => looks.some((isOut) => isOut(thing)) };
  }

  /**
   * A message with its answer, as far as they may be read now. Where something could name what is hidden, one sentence stands
   * instead, until that group shows again. What was done keeps its line and its Undo.
   */
  private seen(turn: Turn, sight: Sight): [MaintenanceWords, MaintenanceAnswer] {
    const { answer, work } = turn;
    const agents = this.deps.started(answer.id);
    const isCovered = coverOf(work, sight);
    const mayTell = knewNothingOf(work, sight.groups) && !inAnswer(turn).some(isCovered);
    return [
      this.wordsSeen(turn, sight),
      {
        ...answer,
        ...(!mayTell && { text: answer.text && LEFT_OUT, task: undefined, question: null, opens: [] }),
        // A line about nothing that the app knows says what the words said.
        done: answer.done.map((line) => ((work.things[line.id]?.length ? work.things[line.id] : inWords(turn)).some(isCovered) ? leftOut(line) : line)),
        agents: mayTell ? agents : agents.map((agent) => ({ ...agent, title: LEFT_OUT })),
      },
    ];
  }

  private wordsSeen(turn: Pick<Turn, 'words' | 'work'>, sight: Sight): MaintenanceWords {
    return inWords(turn).some(coverOf(turn.work, sight)) ? { ...turn.words, text: LEFT_OUT, about: null } : turn.words;
  }

  // ---- What the page sends ----

  /** Takes a message into the chat that it was written in, whichever is open by now. Each ID counts once. */
  say({ chat, id, text, about, picks: pressed, saw, timeZone }: MaintenanceSay): MaintenanceChat | NotTaken {
    if (this.talk.knows(id)) return this.chat([id]);
    if (this.talk.isDeleted(chat)) return { refused: DELETED, gone: true };
    const turns = this.talk.turns(chat);
    const picks = pressed ?? typed(turns, text);
    // A yes or a no is for the question that it was typed under. That one can be closed by now, and another one can wait there.
    if (!pressed && yesOrNoIn(text)) {
      const waits = turns.find(({ answer }) => answer.question?.open)?.answer;
      if (saw && saw !== waits?.id && turns.some(({ answer }) => answer.id === saw)) return { refused: PRESSED_ELSEWHERE };
      if (waits && saw !== waits.id) return { refused: waits.task ? UNREAD : UNSEEN };
    }
    const plan = this.deps.plan();
    const asked = turns.find(({ answer }) => answer.id === picks?.answer) ?? null;
    // A page from before the update can send an answer along into the chat that is open by now.
    if (picks && !asked && this.talk.turn(picks.answer)) return { refused: OTHER_CHAT };
    // A question that names something hidden by now is not there for the person either.
    const question = asked && this.seen(asked, this.sight())[1].question;
    const option = question?.open ? question.options.find((one) => one.id === picks!.option) : undefined;
    if (picks && !option) return { refused: PRESSED_ELSEWHERE };
    // A yes or a no to what this agent asked itself needs no plan.
    const proposal = option ? asked!.work.proposal : null;
    if (!proposal && plan.state !== 'ready') return { refused: plan.line ?? 'No plan can answer now.' };
    const goesOn = proposal && option!.id === YES ? proposal : null;
    // A page from before the update does not know the task, and only says that there is one.
    if (goesOn && asked!.answer.task && saw !== asked!.answer.id) return { refused: UNREAD };
    const { marks } = this.picture(about);
    const seen = about && marks.of(marks.has(about) ?? '');
    const at = new Date().toISOString();
    this.deps.store.transaction(() => {
      for (const turn of turns) {
        if (!turn.answer.question?.open) continue;
        turn.answer.question = { ...turn.answer.question, open: false, picked: turn.answer.id === picks?.answer ? option!.id : null };
        turn.work.proposal = null;
        this.talk.save(turn);
      }
      this.talk.add({
        chat,
        words: { from: 'you', id, at, text, about: seen && { ...about, name: seen.name } },
        answer: {
          from: 'agent', id: crypto.randomUUID(), to: id, at, state: 'waits', text: goesOn?.say ?? (proposal ? (proposal.steps.length ? 'Nothing was changed.' : 'No agent started.') : ''),
          done: [], question: null, agents: [], opens: goesOn?.opens ?? [],
        },
        work: {
          about: seen && about, words: text, names: marks.named(text), told: [], hidden: [...this.deps.hidden()],
          ...(goesOn && { about: asked!.work.about, words: asked!.work.words, told: [...asked!.work.names, ...asked!.work.told], hidden: asked!.work.hidden }),
          timeZone, todo: proposal && (goesOn?.steps ?? []), agent: goesOn?.agent ?? '', undo: {}, things: {}, made: [], proposal: null, hid: [],
        },
      });
    });
    this.tell();
    this.next();
    return this.chat();
  }

  /** What was done before stays, with its Undo. */
  stop(answerId: string): MaintenanceChat {
    const turn = this.talk.turn(answerId);
    if (turn && this.halt(turn)) {
      this.callOff([turn]);
      this.tell();
    }
    return this.chat();
  }

  /** Keeps that an answer was stopped. Whether there was something to stop. */
  private halt(turn: Turn): boolean {
    if (!isUnderWay(turn)) return false;
    this.save(turn, { state: 'stopped' }, { todo: [], agent: '' });
    return true;
  }

  /** Stops the question to a plan that is out for one of these. Only once that is kept, or a write that fails would cost an answer which is still wanted. */
  private callOff(turns: readonly Turn[]): void {
    if (turns.some(({ answer }) => answer.id === this.going?.answer)) this.going!.stop.abort();
  }

  /** Takes back lines of an answer, the last one first. */
  async undo({ answer: answerId, changes }: MaintenanceUndo): Promise<MaintenanceChat> {
    const wanted = new Set(changes);
    const lines = this.talk.turn(answerId)?.answer.done.filter(({ id, state }) => wanted.has(id) && state === 'done') ?? [];
    for (const { id } of lines.reverse()) await this.takeBack(answerId, id);
    return this.chat();
  }

  /** Begins a new chat in place of this one, which stays with all that is under way in it. An empty one is new already. */
  new(chat: string): MaintenanceChat {
    if (chat === this.talk.id && this.talk.turns(chat).length) {
      this.talk.open();
      this.tell();
    }
    return this.chat();
  }

  /** Opens a chat on every device. The one that was open goes to the others. */
  open(chat: string): MaintenanceChat | NotTaken {
    if (this.talk.isDeleted(chat)) return { refused: GONE, gone: true };
    if (chat !== this.talk.id) {
      this.talk.open(chat);
      this.tell();
    }
    return this.chat();
  }

  /** Takes a chat away with all that is under way in it. What was done stays done. Its words are gone for good once nobody can take that back. */
  delete(chat: string): MaintenanceChat {
    if (this.talk.isDeleted(chat)) return this.chat();
    const turns = this.talk.turns(chat);
    this.deps.store.transaction(() => {
      for (const turn of turns) this.halt(turn);
      this.talk.delete(chat);
    });
    this.callOff(turns);
    if (turns.length) this.purges.set(chat, setTimeout(() => this.purge(chat), UNDO_MS).unref());
    this.tell();
    return this.chat();
  }

  bringBack(chat: string): MaintenanceChat | NotTaken {
    if (this.talk.bringBack(chat)) {
      clearTimeout(this.purges.get(chat));
      this.purges.delete(chat);
      this.tell();
    } else if (this.talk.isDeleted(chat)) return { refused: 'This chat is gone for good.', gone: true };
    return this.chat();
  }

  /** Forgets a deleted chat, or all of them. After a stop in between nobody can take a deletion back either. What cannot be written now, as with a full disk, goes with the next start. */
  private purge(chat?: string): void {
    if (chat) this.purges.delete(chat);
    try {
      this.deps.store.transaction(() => this.deps.forget(this.talk.purge(chat)));
    } catch (error) {
      this.deps.log(error);
    }
  }

  /** Something that the open chat shows and does not hold itself changed: the plan, an agent in T3, or what is remembered. */
  shownChanged(): void {
    this.talk.changed();
    this.tell();
  }

  /** To call on any news of the app. Open windows hear of it when it changes what the open chat shows. */
  noticed(): void {
    const seen = JSON.stringify([this.deps.plan(), this.deps.hidden(), this.talk.turns(this.talk.id).map(({ answer }) => this.deps.started(answer.id))]);
    if (seen === this.last) return;
    const isFirst = this.last === null;
    this.last = seen;
    if (!isFirst) this.shownChanged();
  }

  // ---- One message after the other ----

  private tell() {
    this.deps.told(this.talk.revision);
  }

  private save(turn: Turn, answer: Partial<MaintenanceAnswer>, work: Partial<Turn['work']> = {}) {
    Object.assign(turn.answer, answer);
    Object.assign(turn.work, work);
    this.talk.save(turn);
  }

  private next(): void {
    if (this.going || this.closed) return;
    const turn = this.talk.nextUp();
    if (!turn) return;
    const { id } = turn.answer;
    this.going = { answer: id, stop: new AbortController() };
    void this.handle(id, this.going.stop.signal)
      .catch((error: unknown) => {
        this.deps.log(error);
        const now = this.talk.turn(id);
        if (now && this.isOn(id)) this.save(now, { state: 'failed', text: WRONG, question: null, canRetry: false }, { todo: [], agent: '', proposal: null });
      })
      .finally(() => {
        this.going = null;
        if (this.closed) return;
        this.tell();
        this.next();
      });
  }

  /** Whether an answer is still wanted. Not any more once the person stopped it or deleted its chat. */
  private isOn(id: string): boolean {
    const turn = this.talk.turn(id);
    return !this.closed && turn !== null && isUnderWay(turn);
  }

  private async handle(id: string, signal: AbortSignal): Promise<void> {
    const turn = this.talk.turn(id)!;
    this.save(turn, { state: 'reading' });
    this.tell();
    if (!turn.work.todo) {
      const meant = await this.read(turn, signal);
      if (!this.isOn(id)) return;
      if ('why' in meant) {
        return this.save(this.talk.turn(id)!, { state: 'failed', text: meant.why, ...(meant.canRetry === false && { canRetry: false }) }, { todo: [] });
      }
      this.take(this.talk.turn(id)!, meant);
    }
    while (this.isOn(id) && this.talk.turn(id)!.work.todo!.length) await this.doNext(id);
    if (!this.isOn(id)) return;
    await this.startAgent(id);
    const now = this.talk.turn(id);
    if (now && this.isOn(id)) {
      const { text, done, question, opens } = now.answer;
      const saysNothing = !text && !done.length && !question && !opens.length && !this.deps.started(id).length;
      this.save(now, { state: 'ready', ...(saysNothing && { text: NOTHING }) });
    }
  }

  // ---- The question ----

  /** The things that all hands show now, each with its short ID. */
  private picture(about: MaintenanceThing | null): { marks: Marks; shown: Record<string, unknown> } {
    const marks = new Marks();
    const shown = Object.assign({}, ...this.deps.hands.map((hand) => hand.shows(marks.mark, about))) as Record<string, unknown>;
    return { marks, shown };
  }

  private async read({ chat, words, work, answer }: Turn, signal: AbortSignal): Promise<Read | { why: string; canRetry?: false }> {
    const offsetAt = (at: number) => offsetMinutesIn(work.timeZone, new Date(at)) * 60_000;
    const looked: Named[] = [];
    let anew = 0;
    for (let round = 1; ;) {
      const hidden = [...this.deps.hidden()];
      const { marks, shown } = this.picture(work.about);
      const more = Object.fromEntries(looked.flatMap((thing) => {
        const id = marks.has(thing);
        const all = id && this.moreOf(thing, marks);
        return id && all ? [[id, all] as const] : [];
      }));
      const nowMs = Date.now();
      const prompt = maintenancePrompt({
        can: this.can, offsetAt, nowMs, open: work.about && marks.has(work.about), shown, more,
        before: this.before(chat, answer.id, marks, offsetAt), words: words.text, round,
      });
      const got = await this.deps.ask({ key: `maintenance:${answer.id}:${round}:${anew}`, prompt, signal, isRight: () => String(this.deps.hidden()) === String(hidden) });
      if ('none' in got) {
        if (got.none === 'stopped' && !signal.aborted && !this.closed && anew < ANEW && this.deps.plan().state === 'ready') {
          anew += 1;
          continue;
        }
        return this.noAnswer(got);
      }
      const meant = meantBy(got.data, { can: this.can, marks, words: words.text, nowMs, offsetAt });
      const fresh = meant.look.filter(({ id }) => !(id in more));
      if (round >= ROUNDS || !fresh.length) return { ...meant, hidden };
      looked.push(...fresh.map(({ thing }) => thing));
      round += 1;
    }
  }

  private moreOf(thing: Named, marks: Marks): unknown {
    for (const hand of this.deps.hands) {
      const more = hand.more(thing, marks.mark);
      if (more !== null && more !== undefined) return more;
    }
    return null;
  }

  private noAnswer({ none, why, sent }: NotAsked): { why: string; canRetry?: false } {
    const { state, line } = this.deps.plan();
    if (line) return { why: line, ...(state !== 'room' && { canRetry: false as const }) };
    if (none === 'no-plan') return { why: why || 'No plan can answer now.', canRetry: false };
    if (none === 'unusable') return { why: 'Your plan gave an answer that nobody could use. Say it in other words.', canRetry: false };
    if (none === 'no-room') return { why: `${why} Send it again later.` };
    if (none === 'failed' && !sent && why) {
      if (why === NOT_STARTED) return { why: 'Your plan could not be started. Check it in T3, or pick another plan.', canRetry: false };
      return { why: why.startsWith(NO_START) ? why.slice(NO_START.length) : why, canRetry: false };
    }
    return { why: 'Your plan gave no answer. Send it again.' };
  }

  /**
   * What was said in this chat before these words, with the short IDs of what it was about. A message that could name something hidden
   * stays out wholly.
   */
  private before(chat: string, answerId: string, marks: Marks, offsetAt: (at: number) => number): unknown[] {
    const turns = this.talk.turns(chat);
    const { groups, isOut } = this.sight();
    const isClear = (turn: Turn) => knewNothingOf(turn.work, groups) && !inAnswer(turn).some(isOut);
    const told = turns.slice(0, turns.findIndex(({ answer }) => answer.id === answerId)).filter(isClear).slice(-BEFORE);
    return told.map(({ words, answer, work }, index) => ({
      person: cutText(withoutLinksAndKeys(words.text), 600),
      ...(answer.text && { you: cutText(withoutLinksAndKeys(answer.text), 600) }),
      // The words can want a part of the task changed that stands right above them. So that one goes along whole and with its links.
      ...(answer.task && { task: index === told.length - 1 ? answer.task : cutText(withoutLinksAndKeys(answer.task), 600) }),
      ...(answer.question && { options: answer.question.options.map(({ label }) => label) }),
      ...(answer.done.length && {
        app: answer.done.slice(0, MAINTENANCE_CHANGES_MAX).map(({ id, text, until, name, state }) => {
          const [thing] = work.things[id] ?? [];
          const mark = thing && marks.has(thing);
          return [state === 'undone' ? `Taken back: ${text}` : text, until && clockAt(until, offsetAt), name && cutText(withoutLinksAndKeys(name), 120), mark && `(${mark})`].filter(Boolean).join(' ');
        }),
      }),
    }));
  }

  // ---- What the answer comes to ----

  /**
   * Keeps what the answer comes to before anything of it is done. Two things wait for a yes: many changes at once, and an agent
   * with tools. Each change needs the person's own words, but what an agent would do stands in a plan's words alone.
   */
  private take(turn: Turn, { say, steps: wanted, options, agent, opens, names, hidden }: Read) {
    const whole = wanted.map((step) => this.whole(step));
    const steps = whole.map(({ step }) => step);
    const count = whole.reduce((sum, { changes }) => sum + changes, 0);
    const work = { hidden, told: names };
    const task = agent || undefined;
    const starts = agent && 'An agent in T3 would get your words and the task below.';
    if (count > MAINTENANCE_CHANGES_MAX) {
      const { text, named } = inShort(steps, (at) => offsetMinutesIn(turn.work.timeZone, new Date(at)) * 60_000);
      this.save(turn, {
        text: [`That would be ${count} changes at once.`, text, starts, 'Nothing is changed yet.'].filter(Boolean).join(' '), task,
        question: yesOrNo(`Yes, make all ${count}${agent && ' and start the agent'}`),
      }, { ...work, told: [...names, ...named], todo: [], proposal: { say, steps, agent, opens } });
      return;
    }
    if (agent) {
      // What the plan asks back stays in its text, and the buttons are for the yes.
      this.save(turn, { text: [say, starts, 'Shall it start?'].filter(Boolean).join(' '), task, question: yesOrNo('Yes, start it'), opens },
        { ...work, todo: steps, proposal: { say: '', steps: [], agent, opens: [] } });
      return;
    }
    this.save(turn, {
      text: say,
      question: options.length ? { options: options.map((one, index) => ({ id: `o${index + 1}`, ...one })), picked: null, open: true } : null,
      opens,
    }, { ...work, todo: steps });
  }

  /** A change with the single things that it comes to, and how many changes that makes. From here on it stays as it is. */
  private whole(step: Step): { step: Step; changes: number } {
    if (step.refused) return { step, changes: 0 };
    const { things, changes } = this.hands.get(step.do)!.expand?.(step) ?? { things: step.things, changes: Math.max(1, step.things.length) };
    return { step: { ...step, things }, changes };
  }

  /** Does the next change of an answer, and keeps that together with it. */
  private async doNext(id: string): Promise<void> {
    const { todo, made } = this.talk.turn(id)!.work;
    const step = todo![0];
    const to = typeof step.to === 'string' ? made.findLast(({ name }) => isSameName(name, step.to as string)) ?? null : step.to;
    const hidden = this.deps.hidden();
    const keep = (outcomes: Outcome[]) => {
      const turn = this.talk.turn(id);
      // The chat was deleted while it was done, and its words are gone. What was done stays.
      if (!turn) return;
      const { work, answer } = turn;
      const lines = outcomes.map((outcome, index) => ({
        id: crypto.randomUUID(), outcome,
        things: [outcome.made, ...(outcomes.length === step.things.length ? [step.things[index]] : step.things), thingBehind(outcome.to), to].flatMap((thing) => thing ?? []),
      }));
      this.save(turn, { done: [...answer.done, ...lines.map((line) => lineOf(line.id, line.outcome))] }, {
        todo: (work.todo ?? []).slice(1),
        undo: { ...work.undo, ...Object.fromEntries(lines.flatMap(({ id: line, outcome: { undo, refused } }) => (undo === undefined || refused ? [] : [[line, { do: step.do, undo }]]))) },
        things: { ...work.things, ...Object.fromEntries(lines.map(({ id: line, things }) => [line, things])) },
        made: [...work.made, ...outcomes.flatMap((outcome) => outcome.made ?? [])],
        hid: this.hidSince(hidden, work),
      });
    };
    try {
      let later: Promise<Outcome[]> | undefined;
      this.deps.store.transaction(() => {
        const got = this.carryOut(id, step, to);
        if (isPromise(got)) later = got;
        else keep(got);
      });
      if (later) keep(await later);
    } catch (error) {
      const why = whyNot(error);
      if (!why) this.deps.log(error);
      keep(notDone(step, why ?? WRONG));
    }
    this.deps.changed();
    this.tell();
  }

  private carryOut(id: string, step: Step, to: Named | null): Outcome[] | Promise<Outcome[]> {
    if (step.refused) return notDone(step, step.refused);
    if (typeof step.to === 'string' && !to) return notDone(step, `There is no “${step.to}”.`);
    return this.hands.get(step.do)!.carryOut({ ...step, to, at: step.at ? new Date(step.at) : null, words: this.talk.turn(id)!.work.words });
  }

  /** The groups that a message hid itself, with those that were not hidden before its last change. */
  private hidSince(before: readonly string[], { hid }: Work): string[] {
    return [...new Set([...hid, ...this.deps.hidden().filter((group) => !before.includes(group))])];
  }

  private async takeBack(answerId: string, line: string): Promise<void> {
    const undo = this.talk.turn(answerId)?.work.undo[line];
    const hidden = this.deps.hidden();
    const keep = (why: string | null) => {
      const turn = this.talk.turn(answerId);
      if (!turn) return;
      // A refusal can pass, such as when a later change is taken back too. So the line says why and keeps its Undo.
      this.save(turn, { done: turn.answer.done.map((one) => (one.id === line ? { ...one, state: why === null ? 'undone' : 'done', why } : one)) }, { hid: this.hidSince(hidden, turn.work) });
    };
    try {
      let later: Promise<string | null> | undefined;
      this.deps.store.transaction(() => {
        const got = undo ? this.hands.get(undo.do)?.takeBack(undo.undo) ?? null : 'It cannot be taken back.';
        if (isPromise(got)) later = got;
        else keep(got);
      });
      if (later) keep(await later);
    } catch (error) {
      const why = whyNot(error);
      if (!why) this.deps.log(error);
      keep(why ?? WRONG);
    }
    this.deps.changed();
    this.tell();
  }

  /** The rest of a message, which only an agent with tools can do. There is one only after the person said yes to it. */
  private async startAgent(id: string): Promise<void> {
    const { work } = this.talk.turn(id)!;
    if (!work.agent) return;
    const got = await this.deps.start({ id, words: work.words, task: work.agent, about: work.about });
    const turn = this.talk.turn(id);
    if (!turn) return;
    if ('refused' in got) return this.save(turn, { done: [...turn.answer.done, lineOf(crypto.randomUUID(), { text: 'No agent started', refused: got.refused })] }, { agent: '' });
    // It was the last thing to do. A stop that came while it started stopped nothing, and the answer must not say that it did.
    this.save(turn, turn.answer.state === 'stopped' ? { state: 'ready' } : {}, { agent: '' });
  }
}

/** What a plan's answer comes to, and which groups were hidden from it. */
type Read = Meant & Pick<Work, 'hidden'>;

/** A question of the app's own. A yes does what the answer keeps as its proposal, and nothing else. */
const yesOrNo = (yes: string): MaintenanceQuestion => ({
  options: [{ id: YES, label: yes, hint: null }, { id: NO, label: 'No, leave it', hint: null }], picked: null, open: true,
});

const isUnderWay = ({ answer }: Turn) => answer.state === 'waits' || answer.state === 'reading';

/** A yes or a no to what this agent asked itself in this chat, when it was typed and not pressed. A plan would only have it asked again. */
function typed(turns: readonly Turn[], text: string): MaintenanceSay['picks'] {
  const asked = turns.find(({ answer, work }) => answer.question?.open && work.proposal);
  const option = yesOrNoIn(text);
  return asked && option ? { answer: asked.answer.id, option } : undefined;
}

const isSameName = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();
/** What the person's own words can tell of: what they name, what was in front of them, and all that was done for them. */
const inWords = ({ words, work }: Pick<Turn, 'words' | 'work'>): Thing[] => [...work.names, ...(words.about ? [words.about] : []), ...Object.values(work.things).flat()];
/** What the answer can tell of. */
const inAnswer = (turn: Turn): Thing[] => [...inWords(turn), ...turn.work.told, ...(turn.work.about ? [turn.work.about] : [])];
/** What is out of sight for one message. The group that it hid itself is not. */
const coverOf = ({ hid }: Work, { isOut }: Sight) => (thing: Thing) => isOut(thing) && !(thing.kind === 'group' && hid.includes(thing.id));
const thingBehind = (door: Outcome['to']): Thing | null => (door && door.kind !== 'settings' ? door : null);
/** Whether all that is hidden now was hidden already when the plan wrote its part. Of any other group its words can tell. */
const knewNothingOf = ({ hidden }: Work, groups: readonly string[]) => groups.every((group) => hidden.includes(group));
const leftOut = (line: MaintenanceChange): MaintenanceChange => ({
  ...line, text: 'A change in a hidden group', until: null, name: null, to: null, why: line.why && LEFT_OUT,
});

/** What a yes lets happen: each kind of change, with some of the things that it is done to. */
function inShort(steps: readonly Step[], offsetAt: (at: number) => number): { text: string; named: Named[] } {
  const kinds = new Map<string, Named[]>();
  for (const { do: name, things, to, text, at, refused } of steps) {
    if (refused) continue;
    const where = typeof to === 'string' ? to : to?.name;
    const kind = [
      `${name[0].toUpperCase()}${name.slice(1).replace(/_/g, ' ')}`, text && `“${cutText(text, 80)}”`, where && `to “${cutText(where, 80)}”`,
      at && `until ${clockAt(at, offsetAt).replace('T', ' ')}`,
    ].filter(Boolean).join(' ');
    kinds.set(kind, [...(kinds.get(kind) ?? []), ...things]);
  }
  const all = [...kinds].map(([kind, things]) => ({ kind, named: things.slice(0, NAMED), rest: things.length - NAMED }));
  return {
    text: all.map(({ kind, named, rest }) => `${kind}${named.length ? `: ${named.map(({ name }) => `“${cutText(name, 80)}”`).join(', ')}` : ''}${rest > 0 ? ` and ${rest} more` : ''}.`).join(' '),
    named: [...all.flatMap(({ named }) => named), ...steps.flatMap(({ to }) => (to && typeof to !== 'string' ? [to] : []))],
  };
}

const lineOf = (id: string, { text, until, name, to, refused, undo, kept }: Outcome): MaintenanceChange => ({
  id, text, until: until ?? null, name: name ?? null, to: to ?? null,
  state: refused ? 'refused' : undo === undefined ? 'kept' : 'done',
  why: refused ?? (undo === undefined ? kept ?? 'It cannot be taken back.' : null),
});

/** One line for each thing, or a single one for a change that names none. */
const notDone = ({ things }: Step, refused: string): Outcome[] =>
  (things.length ? things.map(({ name }) => ({ text: 'Not changed', name, refused })) : [{ text: 'Not changed', refused }]);
