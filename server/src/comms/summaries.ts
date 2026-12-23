import { createHash } from 'node:crypto';
import { z } from 'zod';
import { clipLine, commsDisplayName } from '@dusk/shared/comms-people';
import { ownWords, teamBesides, teamOrMachine } from '../collectors/comms.js';
import type { Store } from '../db.js';
import { arrayOf, objectSchema, prompt, stringSchema, withoutLinksAndKeys, type LlmResult, type SendCheck } from '../services/automation-llm.js';
import type { CommsItem, CommsMessage, CommsOpenPoint, CommsSummary } from '../types.js';
import { clipAsk, messageKey, openWith, type AboutDeps, type FoundPoint, type Side } from './about.js';
import type { PersonDetails, StoredRow } from './people.js';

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
/** When a call failed, others come first and this one is tried again later. */
const RETRY_MS = 6 * 60 * 60_000;
const CALLS_KEY = 'comms_summary_calls';

/** Counted up when the same messages should get another summary. */
const VERSION = 1;

const ms = (at: string | null | undefined) => Date.parse(at ?? '') || 0;
type Writer = 'you' | 'them' | 'team';

/** The messages of one person that a summary is about. */
export interface Covered {
  /**
   * Names exactly these messages. With one more, one less or a changed one it is another state. Their time
   * is not part of it: a message without one gets that of its file, whenever the file is written.
   */
  state: string;
  isGroup: boolean;
  /** `subject` tells one mail from another, and is null when it says no more than the name. */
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
  // No more than the panel reads of someone, or the two would not mean the same messages.
  for (const { itemId, subject } of waiting.slice(0, MESSAGES_IN_ALL)) {
    if (room === 0) break;
    const item = itemOf(itemId);
    const since = ms(item?.messages?.at(-1)?.sentAt) - OLDEST_MS;
    const messages = (item?.messages ?? []).slice(-Math.min(room, MESSAGES_OF_ONE))
      .filter(({ text, sentAt }) => text.trim() && (!sentAt || ms(sentAt) >= since));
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
  const words = chats.map(({ item, subject, messages }) =>
    [item.id, subject, messages.map(({ id, sender, isOperator, external, text }) => [id, sender, isOperator, external, text])]);
  return { state: createHash('sha256').update(JSON.stringify([VERSION, isGroup, words])).digest('hex'), isGroup, chats };
}

const INSTRUCTION = `You help someone answer their messages. "by" says who wrote each one: "you" is the reader of your words, so call them "you"; "them" is the other side; "team" is a colleague or a machine on the reader's side.
Write short, plain English, whatever language the messages are in, and no formatting.
"summary": one or two sentences on what this is about and where it stands now.
"waitingOnYou": what the reader still has to answer, send or do. "waitingOnThem": what the other side still has to answer, send or do. Questions, requests and promises count. What a later message settled does not. List at most three each, the most urgent first. "text" is a few words that begin with a verb, such as "Send the price list". "messages" holds the numbers of the messages it comes from. In a group, say who asked.
"found" lists what a simple search took for open, each with an ID and the number of its message. "covers" holds the IDs of those that a point says in its own words, with the reminders of the same thing, at most four. "needNothing" holds the IDs of those that ask for nothing and leave nothing to do, such as "See you there". The reader sees all others as well, so never name one that is about something else.
Say only what the messages say. When a message names a day, such as "by Friday", add its date, such as "by Friday 18 December", counted from the day of that message. Words in square brackets stand for a photo, a file, a voice note or a link that you cannot see. A text that ends in … was cut.`;

const DAY_WORDS = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** A link that does not begin with "https://" can hold a key as well. */
const BARE_LINK_RE = /\b(?:[a-z][a-z\d+.-]{0,30}:\/\/|www\.)\S+|(?<![\p{L}\d.-])(?:[\p{L}\d-]+\.)+\p{L}{2,}(?::\d+)?[/?#]\S+/giu;
/** A text as it may go out. Cut it after this: half a key does not look like one. */
const sendable = (text: string) => withoutLinksAndKeys(text).replace(BARE_LINK_RE, '[link]');
/** A sender without a name goes by their number or address. That stays here. */
const NO_NAME_RE = /\S@\S|(?:\d\D{0,2}){5}/;

/** A link, a site, an address or a long number. In an answer it is real only when it went out too. */
const EXACT_RE = /(?:[a-z][a-z\d+.-]{0,30}:\/\/|www\.)\S+|[\p{L}\d._%+-]+@[\p{L}\d.-]+\.\p{L}{2,}|(?:[\p{L}\d-]+\.)+\p{L}{2,}(?:[/?#]\S+)?|\d(?:[ ().-]?\d){8,}/giu;
const spelled = (text: string) => text.toLowerCase().replace(/[^\p{L}\d@/:]/gu, '');

const pointsSchema = z.array(z.object({ text: z.string(), messages: z.array(z.number()), covers: z.array(z.string()) }).strict());
const jsonPoints = arrayOf(objectSchema({ text: stringSchema, messages: arrayOf({ type: 'integer' }), covers: arrayOf(stringSchema) }));
type Answer = { summary: string; needNothing: string[] } & Record<Side, z.infer<typeof pointsSchema>>;

const oneLine = (text: string, max: number) => clipLine(text.replace(/\s*—\s*/g, ', '), max);

/** The question to a plan about one person's messages, and what its answer has to look like. `open` is what Dusk found itself. */
function questionAbout({ chats, isGroup, state }: Covered, team: string[], open: Record<Side, readonly FoundPoint[]>) {
  const isSomeoneElse = teamOrMachine(isGroup ? [] : teamBesides(team, chats.map(({ item }) => item.contact)));
  const isOurs = ({ sender, external }: CommsMessage) => external === false || isSomeoneElse(sender);
  const numbered: { itemId: string; message: CommsMessage; by: Writer }[] = [];
  const conversations = chats.map(({ item, subject, messages }) => {
    // Among colleagues, such as in Slack, whoever writes is the other side.
    const amongUs = messages.every((message) => message.isOperator || isOurs(message));
    return {
      channel: item.channel,
      ...(subject ? { subject: clipLine(sendable(item.subject), SUBJECT_CHARS) } : {}),
      messages: messages.map((message) => {
        const { sender, isOperator, sentAt } = message;
        const by: Writer = isOperator ? 'you' : !amongUs && isOurs(message) ? 'team' : 'them';
        const words = sendable(ownWords(message.text));
        const name = sendable(commsDisplayName(sender));
        return {
          number: numbered.push({ itemId: item.id, message, by }),
          by,
          ...(isOperator || !name || NO_NAME_RE.test(name) ? {} : { name }),
          ...(ms(sentAt) ? { day: DAY_WORDS.format(ms(sentAt)) } : {}),
          text: words.length > MESSAGE_CHARS ? `${words.slice(0, MESSAGE_CHARS)}…` : words,
        };
      }),
    };
  });
  const sent = spelled(conversations.flatMap(({ subject, messages }) => [subject ?? '', ...messages.flatMap(({ name, text }) => [name ?? '', text])]).join(' '));
  const isMadeUp = (text: string) => (text.match(EXACT_RE) ?? []).some((exact) => !sent.includes(spelled(exact)));

  const numberOf = new Map(numbered.map(({ itemId, message }, index) => [messageKey(itemId, message.id), index + 1]));
  // What was found in another message, such as your question in a mail, does not go out and stays listed.
  const offered = (['waitingOnYou', 'waitingOnThem'] as const).flatMap((side) =>
    open[side].filter(({ sources }) => sources.every((key) => numberOf.has(key))).map((point) => ({ ...point, side })));
  const found = offered.map(({ itemId, messageId, whole }, index) =>
    ({ id: `f${index + 1}`, message: numberOf.get(messageKey(itemId, messageId ?? '')), text: clipAsk(sendable(whole), POINT_CHARS) }));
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
      .refine(({ summary, waitingOnYou, waitingOnThem }) => ![summary, ...[...waitingOnYou, ...waitingOnThem].map(({ text }) => text)].some(isMadeUp)),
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
  private readonly failedAt = new Map<string, number>();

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
    if (!covered) return null;
    const row = this.store.db.prepare('SELECT summary_json FROM comms_summaries WHERE state = ?').get(covered.state) as { summary_json: string | null } | undefined;
    return row?.summary_json ? JSON.parse(row.summary_json) as KeptSummary : null;
  }

  /** Null says that a plan gave no usable answer about these messages, so none is asked again. */
  keep({ state, chats }: Covered, summary: KeptSummary | null): void {
    this.store.db.prepare('INSERT OR REPLACE INTO comms_summaries (state, item_ids, summary_json) VALUES (?, ?, ?)')
      .run(state, JSON.stringify(chats.map(({ item }) => item.id)), summary && JSON.stringify(summary));
  }

  /** Drops what was written about messages that nobody has to answer any more. */
  keepOnly(states: readonly string[]): void {
    this.store.db.prepare('DELETE FROM comms_summaries WHERE state NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(states));
    for (const state of this.failedAt.keys()) if (!states.includes(state)) this.failedAt.delete(state);
  }

  isDue({ state }: Covered, now: number): boolean {
    if (now - (this.failedAt.get(state) ?? -Infinity) < RETRY_MS) return false;
    return !this.store.db.prepare('SELECT 1 FROM comms_summaries WHERE state = ?').get(state);
  }

  failed({ state }: Covered, now: number): void {
    this.failedAt.set(state, now);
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

/** The people in Comms as the page and tidying read them, and what the person hid. */
export interface CommsAccess extends AboutDeps {
  hiddenWorkspaces: () => readonly string[];
}

export interface Plan {
  /** As the person knows it from T3. */
  name: string;
  /** Asks the plan. `allow` runs once more right before the messages go out. */
  ask: <T>(prompt: string, schema: Record<string, unknown>, validator: z.ZodType<T>, allow: SendCheck) => Promise<LlmResult<T>>;
  /** Why nothing may go out now, or null. */
  permit: SendCheck;
  signal: AbortSignal;
}

/**
 * Writes a summary for the people who wait and have none for their messages as they are now, the newest
 * first. Its result names nobody.
 */
export async function summarizeWhoWaits(comms: CommsAccess, { name, ask, permit, signal }: Plan): Promise<{ summary: string; error?: string }> {
  const { store, people, summaries, linkedWork, hiddenWorkspaces } = comms;
  const start = Date.now();
  const look = (personId: string) => {
    const details = people.detailsOf(personId);
    const covered = details && coveredBy(details, linkedWork.callsOf(details), (itemId) => store.getCommsById(itemId));
    return covered ? { details, covered } : null;
  };
  const waiting = people.list([], 0).flatMap(({ id }) => look(id) ?? []);
  summaries.keepOnly(waiting.map(({ covered }) => covered.state));
  const hidden = hiddenWorkspaces();
  let calls = 0;
  let written = 0;
  const report = () => (written === 0 ? 'No new summary.' : `Wrote ${written} ${written === 1 ? 'summary' : 'summaries'} of who waits.`);
  for (const { details: { person }, covered } of waiting) {
    if (hidden.includes(person.workspace) || !summaries.isDue(covered, start)) continue;
    if (calls === CALLS_A_RUN || Date.now() - start > RUN_MS) break;
    const stop = permit();
    if (stop) return { summary: `${report()} ${stop}` };
    if (summaries.isDayFull(Date.now())) return { summary: `${report()} No more for now: ${CALLS_A_DAY} a day is the limit.` };
    // Null once they wrote again, were answered, hidden or removed.
    const asBefore = () => {
      const now = hiddenWorkspaces().includes(person.workspace) ? null : look(person.id);
      return now?.covered.state === covered.state ? now.details : null;
    };
    const details = asBefore();
    if (!details) continue;
    const { prompt: question, schema, validator, toSummary } = questionAbout(covered, people.teamOf(person.workspace), openWith(details, comms));
    calls++;
    const result = await ask(question, schema, validator, () => permit() ?? (asBefore() ? null : 'These messages changed.'));
    if (result.ok || result.sent) summaries.countCall(Date.now());
    if (signal.aborted) return { summary: report(), error: 'Automation was interrupted.' };
    if (!result.ok && !result.unusable && !result.refused) {
      // Most likely it is the plan and not these messages. The next run tells: it starts with somebody else.
      if (result.sent) summaries.failed(covered, Date.now());
      return { summary: report(), error: result.error };
    }
    // An answer about messages that are not the newest any more is of no use.
    if ((!result.ok && result.refused) || !asBefore()) continue;
    summaries.keep(covered, result.ok ? toSummary(result.data, name, Date.now()) : null);
    if (result.ok) written++;
  }
  return { summary: report() };
}
