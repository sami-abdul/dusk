import crypto from 'node:crypto';
import { cutText } from '../long-texts.js';
import { offsetMinutesIn } from '../onboarding/quiet-hours.js';
import type { NotAsked } from '../services/ask-at-once.js';
import { clockAt } from '../person-words.js';
import { withoutLinksAndKeys } from '../services/automation-llm.js';
import type { Store } from '../db.js';
import { MAINTENANCE_CHANGES_MAX } from '@dusk/shared';
import type {
  MaintenanceAgent as StartedAgent, MaintenanceAnswer, MaintenanceChange, MaintenanceChat, MaintenancePlan, MaintenanceSay, MaintenanceThing, MaintenanceUndo,
} from '../types.js';
import { Conversation, type Turn } from './conversation.js';
import type { Hand, Named, Outcome } from './hand.js';
import { Marks } from './marks.js';
import { maintenancePrompt, meantBy, ROUNDS, type Meant, type Reading, type Step } from './question.js';

/** How much of the conversation goes along with the next words. */
const BEFORE = 8;
/** How often a question is made anew because the person changed something that it was made from. */
const ANEW = 3;
/** Of many things that a yes is asked for, these are named. */
const NAMED = 8;

const YES = 'yes';
const NO = 'no';
const WRONG = 'Something went wrong here. The log has more.';
const NOTHING = 'I could make nothing of that. Say it in other words.';
const PRESSED_ELSEWHERE = 'This question has its answer by now.';
const EMPTIED = 'This conversation was emptied meanwhile. Your words are still in the box.';

export interface MaintenanceDeps {
  store: Store;
  hands: readonly Hand[];
  /** One question to the plan that the person picked. `isRight` is asked right before it goes out. */
  ask: (question: { key: string; prompt: string; signal: AbortSignal; isRight: () => boolean }) => Promise<{ data: Reading } | NotAsked>;
  plan: () => MaintenancePlan;
  /** Names what a plan may read now. A question that was made before it changed does not go out. */
  mayRead: () => string;
  examples: () => string[];
  /** Starts an agent with tools, once for each ID. Says why none started. */
  start: (request: { id: string; words: string; task: string; about: MaintenanceThing | null }) => Promise<{ refused: string } | { title: string }>;
  /** How the agents of an answer stand now. */
  started: (answerId: string) => StartedAgent[];
  /** Something in the app was changed, so open windows need to hear of it. */
  changed: () => void;
  /** The conversation is another one now. */
  told: (revision: number) => void;
  log: (error: unknown) => void;
}

/** Why nothing was taken. The words stay in the box then. */
export interface NotTaken {
  refused: string;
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
  private seen: string | null = null;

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
    this.next();
  }

  close(): void {
    this.closed = true;
    this.going?.stop.abort();
  }

  chat(): MaintenanceChat {
    const turns = this.talk.turns();
    return {
      id: this.talk.id,
      revision: this.talk.revision,
      messages: turns.flatMap(({ words, answer }) => [words, { ...answer, agents: this.deps.started(answer.id) }]),
      plan: this.deps.plan(),
      examples: turns.length ? [] : this.deps.examples(),
    };
  }

  // ---- What the page sends ----

  /** Takes a message, once for each ID. */
  say({ chat, id, text, about, picks, timeZone }: MaintenanceSay): MaintenanceChat | NotTaken {
    if (this.talk.knows(id)) return this.chat();
    if (chat !== this.talk.id) return { refused: EMPTIED };
    const plan = this.deps.plan();
    const asked = picks ? this.talk.turn(picks.answer) : null;
    const option = asked?.answer.question?.open ? asked.answer.question.options.find((one) => one.id === picks!.option) : undefined;
    if (picks && !option) return { refused: PRESSED_ELSEWHERE };
    // A yes or a no to what this agent asked itself needs no plan.
    const proposal = option ? asked!.work.proposal : null;
    if (!proposal && plan.state !== 'ready') return { refused: plan.line ?? 'No plan can answer now.' };
    const seen = about && this.named(about);
    const at = new Date().toISOString();
    this.deps.store.transaction(() => {
      for (const turn of this.talk.turns()) {
        if (!turn.answer.question?.open) continue;
        turn.answer.question = { ...turn.answer.question, open: false, picked: turn.answer.id === picks?.answer ? option!.id : null };
        turn.work.proposal = null;
        this.talk.save(turn);
      }
      this.talk.add({
        words: { from: 'you', id, at, text, about: seen && { ...about, name: seen.name } },
        answer: {
          from: 'agent', id: crypto.randomUUID(), to: id, at, state: 'waits', text: proposal && option!.id === NO ? 'Nothing was changed.' : '',
          done: [], question: null, agents: [], opens: [],
        },
        work: {
          about: seen && about, timeZone, todo: proposal && (option!.id === YES ? proposal : []), agent: '', undo: {}, things: {}, made: [], proposal: null,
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
    if (turn && (turn.answer.state === 'waits' || turn.answer.state === 'reading')) {
      this.save(turn, { state: 'stopped' }, { todo: [], agent: '' });
      if (this.going?.answer === answerId) this.going.stop.abort();
      this.tell();
    }
    return this.chat();
  }

  /** Takes back lines of an answer, the last one first. */
  async undo({ answer: answerId, changes }: MaintenanceUndo): Promise<MaintenanceChat> {
    const wanted = new Set(changes);
    const lines = this.talk.turn(answerId)?.answer.done.filter(({ id, state }) => wanted.has(id) && state === 'done') ?? [];
    for (const { id } of lines.reverse()) await this.takeBack(answerId, id);
    return this.chat();
  }

  new(chat: string): MaintenanceChat {
    if (chat === this.talk.id) {
      this.talk.empty();
      this.going?.stop.abort();
      this.tell();
    }
    return this.chat();
  }

  /** Something that the conversation shows and does not hold itself changed: the plan, an agent in T3, or what is remembered. */
  shownChanged(): void {
    this.talk.changed();
    this.tell();
  }

  /** To call on any news of the app. Open windows hear of it when it changes what the conversation shows. */
  noticed(): void {
    const seen = JSON.stringify([this.deps.plan(), this.talk.turns().map(({ answer }) => this.deps.started(answer.id))]);
    if (seen === this.seen) return;
    const isFirst = this.seen === null;
    this.seen = seen;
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
    const turn = this.talk.turns().find(({ answer }) => answer.state === 'waits' || answer.state === 'reading');
    if (!turn) return;
    const { id } = turn.answer;
    this.going = { answer: id, stop: new AbortController() };
    void this.handle(id, this.going.stop.signal)
      .catch((error: unknown) => {
        this.deps.log(error);
        const now = this.talk.turn(id);
        if (now && this.isOn(id)) this.save(now, { state: 'failed', text: WRONG }, { todo: [], agent: '' });
      })
      .finally(() => {
        this.going = null;
        if (this.closed) return;
        this.tell();
        this.next();
      });
  }

  /** Whether an answer is still wanted. Not any more once the person stopped it or emptied the conversation. */
  private isOn(id: string): boolean {
    const state = this.talk.turn(id)?.answer.state;
    return !this.closed && (state === 'waits' || state === 'reading');
  }

  private async handle(id: string, signal: AbortSignal): Promise<void> {
    const turn = this.talk.turn(id)!;
    this.save(turn, { state: 'reading' });
    this.tell();
    if (!turn.work.todo) {
      const meant = await this.read(turn, signal);
      if (!this.isOn(id)) return;
      if ('why' in meant) return this.save(this.talk.turn(id)!, { state: 'failed', text: meant.why }, { todo: [] });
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

  /** A thing as the app calls it, or null when it is gone or stands in a hidden group. */
  private named(thing: MaintenanceThing): Named | null {
    const { marks } = this.picture(thing);
    const id = marks.has(thing);
    return id === null ? null : marks.of(id);
  }

  private async read({ words, work, answer }: Turn, signal: AbortSignal): Promise<Meant | { why: string }> {
    const offsetAt = (at: number) => offsetMinutesIn(work.timeZone, new Date(at)) * 60_000;
    const looked: Named[] = [];
    let anew = 0;
    for (let round = 1; ;) {
      const mayRead = this.deps.mayRead();
      const { marks, shown } = this.picture(work.about);
      const more = Object.fromEntries(looked.flatMap((thing) => {
        const id = marks.has(thing);
        const all = id && this.moreOf(thing, marks);
        return id && all ? [[id, all] as const] : [];
      }));
      const nowMs = Date.now();
      const prompt = maintenancePrompt({
        can: this.can, offsetAt, nowMs, open: work.about && marks.has(work.about), shown, more,
        before: this.before(answer.id, marks, offsetAt), words: words.text, round,
      });
      const got = await this.deps.ask({ key: `maintenance:${answer.id}:${round}:${anew}`, prompt, signal, isRight: () => this.deps.mayRead() === mayRead });
      if ('none' in got) {
        if (got.none === 'stopped' && !signal.aborted && !this.closed && anew < ANEW && this.deps.plan().state === 'ready') {
          anew += 1;
          continue;
        }
        return { why: this.noAnswer(got) };
      }
      const meant = meantBy(got.data, { can: this.can, marks, words: words.text, nowMs, offsetAt });
      const fresh = meant.look.filter(({ id }) => !(id in more));
      if (round >= ROUNDS || !fresh.length) return meant;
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

  private noAnswer({ none, why }: NotAsked): string {
    const { line } = this.deps.plan();
    if (line) return line;
    if (none === 'unusable') return 'Your plan gave an answer that nobody could use. Say it in other words.';
    return none === 'no-room' ? `${why} Send it again later.` : 'Your plan gave no answer. Send it again.';
  }

  /** Whether any hand considers this subject or destination hidden. */
  private isHiddenThing(thing: { kind: string; id: string; within?: string } | null | undefined): boolean {
    return Boolean(thing && this.deps.hands.some((hand) => hand.isHidden?.(thing)));
  }

  /** How many concrete changes this step would make. */
  private stepCount(step: Step): number {
    if (step.refused) return 0;
    return this.hands.get(step.do)?.count?.(step) ?? Math.max(1, step.things.length);
  }

  /** The conversation before these words, with the short IDs of what it was about. */
  private before(answerId: string, marks: Marks, offsetAt: (at: number) => number): unknown[] {
    const turns = this.talk.turns();
    return turns.slice(0, turns.findIndex(({ answer }) => answer.id === answerId)).slice(-BEFORE).flatMap(({ words, answer, work }) => {
      const visibleDone = answer.done.filter(({ id, to }) => !this.isHiddenThing(work.things[id]) && !this.isHiddenThing(work.targets?.[id]) && !this.isHiddenThing(to));
      const hadHidden = visibleDone.length < answer.done.length
        || this.isHiddenThing(work.about)
        || (work.proposal?.some((step) => step.things.some((t) => this.isHiddenThing(t)) || (typeof step.to === 'object' && this.isHiddenThing(step.to))) ?? false);
      if (hadHidden && !visibleDone.length) return [];
      return [{
        person: cutText(withoutLinksAndKeys(words.text), 600),
        ...(answer.text && !hadHidden && { you: cutText(withoutLinksAndKeys(answer.text), 600) }),
        ...(answer.question && !hadHidden && { options: answer.question.options.map(({ label }) => label) }),
        ...(visibleDone.length && {
          app: visibleDone.slice(0, MAINTENANCE_CHANGES_MAX).map(({ id, text, until, name, state }) => {
            const thing = work.things[id];
            const mark = thing && marks.has(thing);
            return [state === 'undone' ? `Taken back: ${text}` : text, until && clockAt(until, offsetAt), name && cutText(withoutLinksAndKeys(name), 120), mark && `(${mark})`].filter(Boolean).join(' ');
          }),
        }),
      }];
    });
  }

  // ---- What the answer comes to ----

  /** Keeps what the answer comes to before anything of it is done. */
  private take(turn: Turn, { say, steps, options, agent, opens }: Meant) {
    const counts = steps.map((step) => this.stepCount(step));
    const count = counts.reduce((sum, one) => sum + one, 0);
    if (count > MAINTENANCE_CHANGES_MAX) {
      const names = steps.flatMap(({ things, refused }) => (refused ? [] : things.map(({ name }) => `“${cutText(name, 80)}”`)));
      const rest = names.length - NAMED;
      const which = names.length ? ` ${names.slice(0, NAMED).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}.` : '';
      this.save(turn, {
        text: `That would be ${count} changes at once.${which} Nothing is changed yet.`,
        question: { options: [{ id: YES, label: `Yes, make all ${count}`, hint: null }, { id: NO, label: 'No, leave it', hint: null }], picked: null, open: true },
      }, { todo: [], proposal: steps.map((step, index) => ({ ...step, confirmed: counts[index] })) });
      return;
    }
    this.save(turn, {
      text: say,
      question: options.length ? { options: options.map((one, index) => ({ id: `o${index + 1}`, ...one })), picked: null, open: true } : null,
      opens: opens as MaintenanceAnswer['opens'],
    }, { todo: steps, agent });
  }

  /** Does the next change of an answer, and keeps that together with it. */
  private async doNext(id: string): Promise<void> {
    const step = this.talk.turn(id)!.work.todo![0];
    const resolvedTarget = (made: readonly Named[]): Named | null => {
      if (typeof step.to !== 'string') return step.to;
      const name = step.to.trim().toLowerCase();
      return made.findLast((one) => one.name.trim().toLowerCase() === name) ?? null;
    };
    const keep = (outcomes: Outcome[], target: Named | null, carried: number) => {
      const turn = this.talk.turn(id);
      // The conversation was emptied while it was done. What was done stays.
      if (!turn) return;
      const { work, answer } = turn;
      const all = outcomes.map((outcome, index) => ({ outcome, thing: outcome.made ?? (outcomes.length === step.things.length ? step.things[index] : undefined), id: crypto.randomUUID() }));
      const added = outcomes.some(({ refused }) => !refused) ? carried : 0;
      this.save(turn, { done: [...answer.done, ...all.map(({ outcome, id: line }) => lineOf(line, outcome))] }, {
        todo: (work.todo ?? []).slice(1),
        undo: { ...work.undo, ...Object.fromEntries(all.flatMap(({ outcome, id: line }) => (outcome.undo === undefined || outcome.refused ? [] : [[line, { do: step.do, undo: outcome.undo }]]))) },
        things: { ...work.things, ...Object.fromEntries(all.flatMap(({ thing, id: line }) => (thing ? [[line, thing]] : []))) },
        ...(target && { targets: { ...(work.targets ?? {}), ...Object.fromEntries(all.map(({ id: line }) => [line, target])) } }),
        made: [...work.made, ...outcomes.flatMap(({ made }) => made ?? [])],
        ...(added && { doneCount: (work.doneCount ?? 0) + added }),
      });
    };
    let target: Named | null = null;
    let carried = 0;
    try {
      let later: Promise<Outcome[]> | undefined;
      this.deps.store.transaction(() => {
        target = resolvedTarget(this.talk.turn(id)!.work.made);
        carried = this.stepCount({ ...step, to: target });
        const got = this.carryOut(id, step, target);
        if (isPromise(got)) later = got;
        else keep(got, target, carried);
      });
      if (later) keep(await later, target, carried);
    } catch (error) {
      const why = whyNot(error);
      if (!why) this.deps.log(error);
      keep(notDone(step, why ?? WRONG), target, 0);
    }
    this.deps.changed();
    this.tell();
  }

  private carryOut(id: string, step: Step, target: Named | null): Outcome[] | Promise<Outcome[]> {
    const { words, work, answer } = this.talk.turn(id)!;
    if (step.refused) return notDone(step, step.refused);
    if (typeof step.to === 'string' && step.to.trim() && !target) return notDone(step, `There is no “${step.to}”.`);
    const used = work.doneCount ?? answer.done.filter(({ state }) => state !== 'refused').length;
    const limit = step.confirmed ?? Math.max(0, MAINTENANCE_CHANGES_MAX - used);
    return this.hands.get(step.do)!.carryOut({ ...step, to: target, at: step.at ? new Date(step.at) : null, words: words.text, limit });
  }

  private async takeBack(answerId: string, line: string): Promise<void> {
    const undo = this.talk.turn(answerId)?.work.undo[line];
    const keep = (why: string | null) => {
      const turn = this.talk.turn(answerId);
      if (!turn) return;
      this.save(turn, { done: turn.answer.done.map((one) => (one.id === line ? { ...one, state: why === null ? 'undone' : 'kept', why } : one)) });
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

  /** The rest of a message, which only an agent with tools can do. */
  private async startAgent(id: string): Promise<void> {
    const { words, work } = this.talk.turn(id)!;
    if (!work.agent) return;
    const got = await this.deps.start({ id, words: words.text, task: work.agent, about: work.about });
    const turn = this.talk.turn(id);
    if (!turn) return;
    this.save(turn, 'refused' in got ? { done: [...turn.answer.done, lineOf(crypto.randomUUID(), { text: 'No agent started', refused: got.refused })] } : {}, { agent: '' });
  }
}

const lineOf = (id: string, { text, until, name, to, refused, undo, kept }: Outcome): MaintenanceChange => ({
  id, text, until: until ?? null, name: name ?? null, to: to ?? null,
  state: refused ? 'refused' : undo === undefined ? 'kept' : 'done',
  why: refused ?? (undo === undefined ? kept ?? 'It cannot be taken back.' : null),
});

/** One line for each thing, or a single one for a change that names none. */
const notDone = ({ things }: Step, refused: string): Outcome[] =>
  (things.length ? things.map(({ name }) => ({ text: 'Not changed', name, refused })) : [{ text: 'Not changed', refused }]);
