import { createHash } from 'node:crypto';
import { z } from 'zod';
import { clipLine, commsDisplayName } from '@dusk/shared/comms-people';
import { plainWords } from '@dusk/shared/markdown';
import { ownWords, teamBesides, teamOrMachine } from '../collectors/comms.js';
import type { Store } from '../db.js';
import { cutText } from '../long-texts.js';
import { EARLIER_QUIET_ZONE } from '../onboarding/quiet-hours.js';
import { personOffsetMs, personTimeZone } from '../person-time.js';
import {
  arrayOf, INTERRUPTED, objectSchema, prompt, stringSchema, withoutLinksAndKeys, type LlmResult, type SendCheck,
} from '../services/automation-llm.js';
import type { CommsItem, CommsMessage, CommsOpenPoint, CommsPerson, CommsSummary } from '../types.js';
import { clipAsk, messageKey, openWith, type AboutDeps, type FoundPoint, type Side } from './about.js';
import { withoutSlackMarks, type PersonDetails, type StoredRow } from './people.js';

/** What goes out about one person at most: the newest messages of the conversations that wait. */
const MESSAGES_OF_ONE = 24;
const MESSAGES_IN_ALL = 40;
const OLDEST_MS = 30 * 24 * 60 * 60_000;
const MESSAGE_CHARS = 2000;
const SUBJECT_CHARS = 200;
/** Below both, the panel's status line quotes them already. */
const ENOUGH_MESSAGES = 3;
const ENOUGH_CHARS = 400;

const TEXT_CHARS = 400;
const POINT_CHARS = 160;
const POINTS = 3;
/** One point can stand for a question and its reminders. One that claims more stands for none. */
const COVERS = 4;

const CALLS_A_DAY = 40;
const DAY_MS = 24 * 60 * 60_000;
const CALLS_A_RUN = 5;
/** A person may wait for the run they started, so no call starts after this. */
const RUN_MS = 60_000;
/** When a call failed, others come first and this one is tried again later, or when a person presses for a run. */
const RETRY_MS = 6 * 60 * 60_000;
const CALLS_KEY = 'comms_summary_calls';
const NOT_USABLE = 'The plan gave no usable answer about somebody who waits.';

/** Counted up when the same messages should get another summary. */
const VERSION = 1;

const ms = (at: string | null | undefined) => Date.parse(at ?? '') || 0;
type Writer = 'you' | 'them' | 'team';

/** The messages of one person that a summary is about. */
export interface Covered {
  /**
   * Names exactly the messages that wait. With one more, one less or a changed one it is another state, also
   * when the new one is a photo without a word. Their time is not part of it: a message without one gets
   * that of its file, whenever the file is written.
   */
  state: string;
  isGroup: boolean;
  /** Only a mail has a `subject`. The title of a chat's log says who it is with. */
  chats: { item: CommsItem; subject: string | null; messages: CommsMessage[] }[];
}

type ItemOf = (itemId: string) => CommsItem | null | undefined;

/**
 * What a plan may read of a person, as the tidying promise says: conversations that wait, and nothing
 * else. Null when there is nothing to sum up. Null too when the newest contact is somewhere the plan
 * may not look, such as your answer by mail or one of `calls`: a summary would not know of it.
 */
function coveredBy({ person, own }: PersonDetails, calls: readonly StoredRow[], itemOf: ItemOf): Covered | null {
  if (person.next !== 'you') return null;
  const waiting = person.conversations.filter(({ kind, next }) => kind === 'chat' && next === 'you');
  let room = MESSAGES_IN_ALL;
  const chats: Covered['chats'] = [];
  const seen: unknown[] = [];
  // No more than the panel reads of someone, or the two would not mean the same messages.
  for (const { itemId, subject: title, channelGroup } of waiting.slice(0, MESSAGES_IN_ALL)) {
    if (room === 0) break;
    const item = itemOf(itemId);
    const subject = channelGroup === 'Email' || channelGroup === 'Missive' ? title : null;
    const recent = (item?.messages ?? []).slice(-Math.min(room, MESSAGES_OF_ONE));
    seen.push([itemId, subject, recent.map(({ id, sender, isOperator, external, text }) => [id, sender, isOperator, external, text])]);
    const since = ms(recent.at(-1)?.sentAt) - OLDEST_MS;
    const messages = recent.filter(({ text, sentAt }) => text.trim() && (!sentAt || ms(sentAt) >= since));
    if (!item || messages.length === 0) continue;
    room -= messages.length;
    // The newest conversation comes last, like the newest message.
    chats.unshift({ item, subject, messages });
  }
  const said = chats.flatMap(({ messages }) => messages);
  if (said.length < ENOUGH_MESSAGES && said.reduce((sum, { text }) => sum + ownWords(text).length, 0) < ENOUGH_CHARS) return null;
  const mayLook = new Set(waiting.map(({ itemId }) => itemId));
  const newest = Math.max(...said.map(({ sentAt }) => ms(sentAt)));
  if ([...own, ...calls].some(({ row, lastContact }) => !mayLook.has(row.itemId) && lastContact > newest)) return null;
  const isGroup = person.kind === 'group';
  // Days are counted where the person is, so in another zone the same messages are another question.
  // The zone earlier builds were made in goes without its name, as it did there, so their summaries stay.
  const zone = personTimeZone() === EARLIER_QUIET_ZONE ? [] : [personTimeZone()];
  return { state: createHash('sha256').update(JSON.stringify([VERSION, isGroup, seen, ...zone])).digest('hex'), isGroup, chats };
}

const INSTRUCTION = `You help someone answer their messages. "by" says who wrote each one: "you" is the reader of your words, so call them "you"; "them" is the other side; "team" is a colleague or a machine on the reader's side.
Write short, plain English, whatever language the messages are in, and no formatting.
"summary": one or two sentences on what this is about and where it stands now.
"waitingOnYou": what the reader still has to answer, send or do. "waitingOnThem": what the other side still has to answer, send or do. Questions, requests and promises count. What a later message settled does not. List at most three each, the most urgent first. "text" is a few words that begin with a verb, such as "Send the price list". "messages" holds the numbers of the messages it comes from. In a group, say who asked.
"found" lists what a simple search took for open, each with an ID and the number of its message. "covers" holds the IDs of those that a point says in its own words, with the reminders of the same thing, at most four. "needNothing" holds the IDs of those that ask for nothing and leave nothing to do, such as "See you there". The reader sees all others as well, so never name one that is about something else.
Say only what the messages say. When a message names a day, such as "by Friday", add its date, such as "by Friday 18 December", counted from the day of that message. Words in square brackets stand for a photo, a file, a voice note or a link that you cannot see. A text that ends in … was cut.`;

const DAY_WORDS = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** The day the person's clock had then, such as "Friday 18 December 2026". */
export const dayWords = (at: number) => DAY_WORDS.format(at + personOffsetMs(at));

/** A link that does not begin with "https://" can hold a key as well. */
const BARE_LINKS = [
  // app://…, www.…
  /\b(?:[a-z][a-z\d+.-]{0,30}:\/\/|www\.)\S+/gi,
  // northwind.example/…, 192.0.2.7/…, nas:5000/…
  /(?<![\p{L}\d.-])(?:(?:[\p{L}\d-]+\.)+\p{L}{2,}|(?:\d{1,3}\.){3}\d{1,3}|[a-z][a-z\d-]*(?=:\d\d))(?::\d+)?[/?#]\S+/giu,
  // …?name=value
  /(?<![\w.~:/%@+-])[\w.~:/%@+-]*[?&#][\w.~%-]+=\S+/g,
];
/** A text as it may go out. Cut it after this: half a key does not look like one. */
export const sendable = (text: string) => BARE_LINKS.reduce((left, link) => left.replace(link, '[link]'), withoutLinksAndKeys(text));
/** A sender without a name goes by their number or address. That stays here. */
export const NO_NAME_RE = /\S@\S|(?:\d\D{0,2}){5}/;

/** A site or an address. "Next.js" looks like one too. */
const SITE_RE = /(?:[\p{L}\d._%+-]+@)?(?:[\p{L}\d-]+\.)+\p{L}{2,}/gu;
/** A number long enough to call or to pay to, however it is written. */
export const NUMBER_RE = /\d(?:[\s()./\u2010-\u2015-]{0,3}\d){8,}/g;
/** With the time behind it, "18.12.2026 14:30" is as long as a number to call. */
const DATE_RE = /(?<![\d./-])(?:\d{4}-\d\d-\d\d|(?:0?[1-9]|[12]\d|3[01])([./-])(?:0?[1-9]|[12]\d|3[01])\1(?:20)?\d\d)(?![./-]?\d)/g;
export const longNumbersIn = (text: string): string[] => text.replace(DATE_RE, '|').match(NUMBER_RE) ?? [];
const wordsOf = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()} `;
/** "+49 (0)170 …" and "0170 …" are one number. */
const digitsOf = (text: string) => text.replace(/\(0\)|\D/g, '').replace(/^0+/, '');

/** Tells whether a text names a link, or a site, an address or a long number that `sent` does not have. */
export function madeUpBeside(sent: string): (text: string) => boolean {
  const words = wordsOf(sent);
  const numbers = longNumbersIn(sent).map(digitsOf);
  // Digits of another script cannot be compared.
  const hasOtherDigits = /(?!\d)\p{Nd}/u.test(sent);
  // Whole words, so "Northwind company" does not make "northwind.co" real. "next js" and "nextjs" do for "Next.js".
  const isSiteKnown = (site: string) => [site, site.replaceAll('.', '')].some((spelling) => words.includes(wordsOf(spelling)));
  const isNumberKnown = (number: string) => hasOtherDigits || numbers.some((known) => known.includes(digitsOf(number)));
  return (text) => sendable(text) !== text || !(text.match(SITE_RE) ?? []).every(isSiteKnown) || !longNumbersIn(text).every(isNumberKnown);
}

const pointsSchema = z.array(z.object({ text: z.string(), messages: z.array(z.number()), covers: z.array(z.string()) }).strict());
const jsonPoints = arrayOf(objectSchema({ text: stringSchema, messages: arrayOf({ type: 'integer' }), covers: arrayOf(stringSchema) }));
type Answer = { summary: string; needNothing: string[] } & Record<Side, z.infer<typeof pointsSchema>>;

export const oneLine = (text: string, max: number) => clipLine(plainWords(cutText(text, 2_000)).replace(/ ?— ?/g, ', '), max);

/** The question to a plan about one person's messages, and what its answer has to look like. `open` is what Dusk found itself. */
function questionAbout({ chats, isGroup, state }: Covered, team: string[], open: Record<Side, readonly FoundPoint[]>) {
  const isSomeoneElse = teamOrMachine(isGroup ? [] : teamBesides(team, chats.map(({ item }) => item.contact)));
  const isOurs = ({ sender, external }: CommsMessage) => external === false || isSomeoneElse(sender);
  const numbered: { itemId: string; message: CommsMessage; by: Writer }[] = [];
  const conversations = chats.map(({ item, subject: title, messages }) => {
    // What a log is called can hold the number or the address it is with.
    const subject = title && clipLine(sendable(item.subject), SUBJECT_CHARS);
    // Among colleagues, such as in Slack, whoever writes is the other side.
    const amongUs = messages.every((message) => message.isOperator || isOurs(message));
    return {
      channel: item.channel,
      ...(subject && !/\S@\S/.test(subject) && longNumbersIn(subject).length === 0 ? { subject } : {}),
      messages: messages.map((message) => {
        const { sender, isOperator, sentAt } = message;
        const by: Writer = isOperator ? 'you' : !amongUs && isOurs(message) ? 'team' : 'them';
        const words = sendable(ownWords(message.text));
        const name = sendable(commsDisplayName(sender));
        return {
          number: numbered.push({ itemId: item.id, message, by }),
          by,
          ...(isOperator || !name || NO_NAME_RE.test(name) ? {} : { name }),
          ...(ms(sentAt) ? { day: dayWords(ms(sentAt)) } : {}),
          text: words.length > MESSAGE_CHARS ? `${words.slice(0, MESSAGE_CHARS)}…` : words,
        };
      }),
    };
  });
  const numberOf = new Map(numbered.map(({ itemId, message }, index) => [messageKey(itemId, message.id), index + 1]));
  // What was found in another message, such as your question in a mail, does not go out and stays listed.
  const offered = (['waitingOnYou', 'waitingOnThem'] as const).flatMap((side) =>
    open[side].filter(({ sources }) => sources.every((key) => numberOf.has(key))).map((point) => ({ ...point, side })));
  const found = offered.map(({ itemId, messageId, whole }, index) =>
    ({ id: `f${index + 1}`, message: numberOf.get(messageKey(itemId, messageId ?? '')), text: clipAsk(sendable(whole), POINT_CHARS) }));
  const isMadeUp = madeUpBeside([
    ...conversations.flatMap(({ subject, messages }) => [subject ?? '', ...messages.flatMap(({ name, text }) => [name ?? '', text])]),
    ...found.map(({ text }) => text),
  ].join(' | '));
  /** The found points that an answer names and may take off the list. */
  const named = (ids: string[], mayTake: (point: typeof offered[number]) => boolean) =>
    offered.filter((point, at) => ids.includes(found[at].id) && mayTake(point)).map(({ id }) => id);

  const toPoints = (side: Side, answer: Answer) => answer[side].flatMap(({ text, messages, covers }, index) => {
    const from = numbered.filter((_, at) => messages.includes(at + 1));
    const words = oneLine(text, POINT_CHARS);
    // Without a message to look it up in, nobody can check it.
    if (from.length === 0 || !words) return [];
    // It is as old as the first message that asked for it, or that promised it.
    const { itemId, message } = from.find(({ by }) => (by === 'you') === (side === 'waitingOnThem')) ?? from[0];
    const point: CommsOpenPoint = { id: [state.slice(0, 12), side, index].join('/'), text: words, at: message.sentAt ?? null, itemId, messageId: message.id || null };
    // A question stays on its side. "I will send it" may turn out to be theirs to do.
    return [{ point, covers: covers.length > COVERS ? [] : named(covers, (one) => !one.asks || one.side === side) }];
  }).slice(0, POINTS);

  return {
    prompt: prompt(INSTRUCTION, { group: isGroup, conversations, found }),
    schema: objectSchema({ summary: stringSchema, waitingOnYou: jsonPoints, waitingOnThem: jsonPoints, needNothing: arrayOf(stringSchema) }),
    validator: z.object({ summary: z.string().trim().min(1), waitingOnYou: pointsSchema, waitingOnThem: pointsSchema, needNothing: z.array(z.string()) }).strict()
      // Checked both raw (before links drop) and as shown (after marks come out), capped at 2,000 chars.
      .refine(({ summary }) => !isMadeUp(cutText(summary, 2_000)) && !isMadeUp(oneLine(summary, TEXT_CHARS)))
      .refine(({ waitingOnYou, waitingOnThem }) => ![...waitingOnYou, ...waitingOnThem].some(({ text }) => isMadeUp(cutText(text, 2_000)) || isMadeUp(oneLine(text, POINT_CHARS)))),
    toSummary(answer: Answer, madeBy: string, now: number): KeptSummary {
      const [onYou, onThem] = [toPoints('waitingOnYou', answer), toPoints('waitingOnThem', answer)];
      return {
        text: oneLine(answer.summary, TEXT_CHARS),
        waitingOnYou: onYou.map(({ point }) => point),
        waitingOnThem: onThem.map(({ point }) => point),
        madeAt: new Date(now).toISOString(),
        madeBy,
        upToMessageId: chats.at(-1)!.messages.at(-1)!.id,
        dealtWith: [...[...onYou, ...onThem].flatMap(({ covers }) => covers), ...named(answer.needNothing, ({ asks }) => !asks)],
      };
    },
  };
}

/** A summary with the IDs of the found points that need no line of their own beside it. */
export interface KeptSummary extends CommsSummary {
  dealtWith: string[];
}

/** The summaries, one for each state, kept in Dusk's own database. A removed conversation takes its summary along. */
export class CommsSummaries {
  /** The last call about each state that failed, and the plan it went to. */
  private readonly failures = new Map<string, { plan: string; at: number }>();

  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS comms_summaries (
        state TEXT PRIMARY KEY,
        item_ids TEXT NOT NULL,
        summary_json TEXT
      );
      CREATE TRIGGER IF NOT EXISTS comms_summary_removed AFTER DELETE ON comms_items BEGIN
        DELETE FROM comms_summaries WHERE instr(item_ids, json_quote(OLD.id)) > 0;
      END
    `);
  }

  /** The summary of someone's messages as they are now, or null when there is none. */
  about(details: PersonDetails, calls: readonly StoredRow[], itemOf: ItemOf): KeptSummary | null {
    const covered = coveredBy(details, calls, itemOf);
    const kept = covered && this.kept(covered);
    return typeof kept === 'string' ? null : kept;
  }

  /** The ID of a plan in place of a summary says that it gave no usable answer, so it is not asked about these messages again. */
  keep({ state, chats }: Covered, summary: KeptSummary | string): void {
    this.store.db.prepare('INSERT OR REPLACE INTO comms_summaries (state, item_ids, summary_json) VALUES (?, ?, ?)')
      .run(state, JSON.stringify(chats.map(({ item }) => item.id)), JSON.stringify(summary));
  }

  /** Null also for what an earlier version kept of an answer it could not use. It did not say whose it was. */
  private kept({ state }: Covered): KeptSummary | string | null {
    const row = this.store.db.prepare('SELECT summary_json FROM comms_summaries WHERE state = ?').get(state) as { summary_json: string | null } | undefined;
    return row?.summary_json ? JSON.parse(row.summary_json) as KeptSummary | string : null;
  }

  /** Drops what was written about messages that nobody has to answer any more. */
  keepOnly(states: readonly string[]): void {
    this.store.db.prepare('DELETE FROM comms_summaries WHERE state NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(states));
    for (const state of this.failures.keys()) if (!states.includes(state)) this.failures.delete(state);
  }

  isMissing(covered: Covered): boolean {
    const kept = this.kept(covered);
    return !kept || typeof kept === 'string';
  }

  /** Whether this plan already gave an answer about these messages that could not be used. */
  gaveUp(covered: Covered, plan: string): boolean {
    return this.kept(covered) === plan;
  }

  /** When a call about them last failed, or 0. */
  lastFailure({ state }: Covered): number {
    return this.failures.get(state)?.at ?? 0;
  }

  /** Whether a call to this plan about them failed so recently that a run by the clock leaves them alone. */
  rests({ state }: Covered, plan: string, now: number): boolean {
    const last = this.failures.get(state);
    return last?.plan === plan && now - last.at < RETRY_MS;
  }

  failed({ state }: Covered, plan: string, now: number): void {
    this.failures.set(state, { plan, at: now });
  }

  /** When something was sent in the last 24 hours, whatever came of it. */
  private calls(now: number): number[] {
    let times: unknown;
    try {
      times = JSON.parse(this.store.getMeta(CALLS_KEY) ?? '[]');
    } catch {
      // An unreadable record counts as none.
    }
    return Array.isArray(times) ? times.filter((time) => typeof time === 'number' && time <= now && now - time < DAY_MS) : [];
  }

  isDayFull(now: number): boolean {
    return this.calls(now).length >= CALLS_A_DAY;
  }

  countCall(now: number): void {
    this.store.setMeta(CALLS_KEY, JSON.stringify([...this.calls(now), now]));
  }
}

export interface Plan {
  /** As the person knows it from T3. */
  name: string;
  /** Tells it and its model from any other, which is asked anew about what this one did not answer. */
  id: string;
  /** Asks the plan. `allow` runs once more right before the messages go out. */
  ask: <T>(prompt: string, schema: Record<string, unknown>, validator: z.ZodType<T>, allow: SendCheck) => Promise<LlmResult<T>>;
  /** Why nothing may go out now, or null. */
  permit: SendCheck;
  /** A person pressed for this run, so it also tries again what failed a short while ago. */
  byHand: boolean;
  /** Whether it may read of someone in this workspace. It never reads what stands in a hidden group. */
  mayRead: (person: Pick<CommsPerson, 'workspace'>) => boolean;
  signal: AbortSignal;
}

/**
 * Writes a summary for the people who wait and have none for their messages as they are now, the newest
 * first and those that failed before last. Its result names nobody, and says why somebody still has none.
 */
export async function summarizeWhoWaits(comms: AboutDeps, { name, id, ask, permit, byHand, mayRead, signal }: Plan): Promise<{ summary: string; did: string; stopped: string; error?: string }> {
  const { store, people, summaries, linkedWork, hiddenGroups } = comms;
  const start = Date.now();
  const itemOf = (itemId: string) => {
    const item = store.getCommsById(itemId);
    return item && withoutSlackMarks(item);
  };
  const look = (personId: string, hidden?: ReadonlySet<string>) => {
    const details = people.detailsOf(personId, hidden);
    const covered = details && coveredBy(details, linkedWork.callsOf(details), itemOf);
    return covered ? { details, covered } : null;
  };
  const whoWaits = (hidden?: ReadonlySet<string>) => people.list(hidden, 0).flatMap(({ id }) => look(id, hidden) ?? []);
  const waiting = whoWaits(hiddenGroups());
  // What was written stays while a group is hidden, for when it is shown again.
  summaries.keepOnly([...waiting, ...whoWaits()].map(({ covered }) => covered.state));
  let calls = 0;
  let written = 0;
  /** Why somebody still has none. */
  const reasons = new Set<string>();
  const end = (stop?: string) => {
    if (stop) reasons.add(stop);
    const did = written === 0 ? '' : `Wrote ${written} ${written === 1 ? 'summary' : 'summaries'} of who waits.`;
    const stopped = [...reasons].join(' ');
    return { summary: `${did || 'No new summary.'} ${stopped}`.trim(), did, stopped };
  };
  const missing = waiting.filter(({ details: { person }, covered }) => mayRead(person) && summaries.isMissing(covered));
  const due = missing
    .filter(({ covered }) => !summaries.gaveUp(covered, id) && (byHand || !summaries.rests(covered, id, start)))
    // Of those that failed, the one longest ago comes first, so one that fails each time holds up no other.
    .sort((a, b) => summaries.lastFailure(a.covered) - summaries.lastFailure(b.covered));
  // Each run says so for as long as they wait.
  if (missing.some(({ covered }) => summaries.gaveUp(covered, id))) reasons.add(NOT_USABLE);
  for (const { details: { person }, covered } of due) {
    const stop = permit();
    if (stop) return end(stop);
    if (summaries.isDayFull(Date.now())) return end(`No more for now: ${CALLS_A_DAY} a day is the limit.`);
    if (calls === CALLS_A_RUN || Date.now() - start > RUN_MS) return end('A later run goes on with the others.');
    // Null once they wrote again, were answered, hidden or taken out.
    const asBefore = () => {
      const now = mayRead(person) ? look(person.id, hiddenGroups()) : null;
      return now?.covered.state === covered.state ? now.details : null;
    };
    const details = asBefore();
    if (!details) continue;
    const { prompt: question, schema, validator, toSummary } = questionAbout(covered, people.teamOf(person.workspace), openWith(details, comms));
    const result = await ask(question, schema, validator, () => permit() ?? (asBefore() ? null : 'These messages changed.'));
    if (result.ok || result.sent) {
      calls++;
      summaries.countCall(Date.now());
    }
    if (signal.aborted) return { ...end(), error: INTERRUPTED };
    if (!result.ok && result.tooLong) {
      // Nothing went out. Another plan may take them all, so the next run looks again.
      reasons.add('Somebody wrote more than this plan takes.');
      continue;
    }
    if (!result.ok && result.refused) {
      // These messages changed, or nothing may go out any more.
      const why = permit();
      if (why) return end(why);
      continue;
    }
    if (!result.ok && !result.unusable) {
      // Most likely it is the plan and not these messages. The next run tells: it starts with somebody else.
      if (result.sent) summaries.failed(covered, id, Date.now());
      return { ...end(), error: result.error };
    }
    // An answer about messages that are not the newest any more is of no use.
    if (!asBefore()) continue;
    summaries.keep(covered, result.ok ? toSummary(result.data, name, Date.now()) : id);
    if (result.ok) written++;
    else reasons.add(NOT_USABLE);
  }
  return end();
}
