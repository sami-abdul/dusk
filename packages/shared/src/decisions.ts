/**
 * Decision answers, and the hashes that tell whether a decision, a set of questions or a draft is
 * still the one the operator saw.
 *
 * Receipts stored by earlier versions hold these hashes. Changing what goes into one makes stored
 * answers look stale, so treat each input format as a storage format.
 */

import type { Needed } from './contracts/needed.js';
import { mayMeanMore } from './plain-answers.js';
import type { AskItem, EnvironmentSource, InboxCard, NeedsOperatorItem, OfferedAnswer } from './types.js';

// Available in Node and in every browser. Declared here because shared code loads neither set of types.
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

/** `offered` is an answer that the picked plan read in the message, see `contracts/asks.ts`. */
export type DecisionChoice = 'default' | 'approve' | 'override' | 'hold' | 'done' | 'offered';

/** One answer. The `expected*` fields say what the operator saw, so a stale answer gets a 409. */
export interface DecisionSelection {
  index: number;
  choice: DecisionChoice;
  /** With `offered`, for a message to a person: the text that went out, when the operator changed it. */
  overrideText?: string;
  /**
   * With `offered`: which of `answers` of the item, or its default. `missing` asks the agent for what the item points at
   * and the thread does not hold, and leaves the item open.
   */
  offered?: number | 'default' | 'missing';
  /** With `offered`: the `id` of the reading that the operator saw. */
  reading?: string;
  /** With `offered` or `done`: the operator pressed once more to confirm the answer. */
  confirmed?: boolean;
  /** Approve the plan only. The operator still has to complete the external step. */
  awaitOperator?: boolean;
  /**
   * With `hold`: the day on which the operator comes back to it, such as "2026-12-29", on their own calendar. The item stays
   * open and waits for that day. Null for none. A page from before this says nothing, and a day from earlier stays then.
   */
  until?: string | null;
  /** Required for `default` and `approve`: the exact default the operator saw. */
  expectedDefaultAction?: string;
  expectedAsk?: string;
  expectedContext?: string | null;
  /** `hashDecisionItem` of the item, when the caller has it. */
  expectedItemHash?: string;
  /** The last observed revision, including a deferral, or null for an untouched item. */
  expectedPriorAnsweredAt?: string | null;
}

/** The server's earlier name for `DecisionSelection`. */
export type DecisionSelectionInput = DecisionSelection;

export interface StoredAnsweredDecision {
  choice: DecisionChoice;
  text: string;
  answeredAt: string;
  itemHash: string;
  itemNumber: number;
  /**
   * `words`: no button was pressed. The person wrote to the agent, and the picked plan read that this settles
   * the item. `choice` is `override` then, and `text` holds the words of theirs that settle it.
   */
  by?: 'words';
  /** The words are the agent's: it wrote later that nothing waits there any more, as the plan read it. */
  whose?: 'agent';
  /** The ID that message has in T3. */
  said?: string;
}

/** `metadata.closedByWords` of a card that is done because the plan read that the person's own words settled what was left. */
export interface ClosedByWords {
  at: string;
  /** When the person wrote them. They can have taken a while to get to the agent, so what is newer than they are goes by this. */
  writtenAt?: string;
  words: string;
  /** The ID that message has in T3. */
  said?: string;
}

/** An item that the person moved to another day, in their own words or with "Not now". It is still open, and nothing is needed for it until then. */
export interface MovedDecision extends Needed {
  /** When they wrote these words, or pressed. */
  movedAt: string;
  itemHash: string;
}

export interface StoredAnsweredDecisionsState {
  askMessageId: string | null;
  items: Record<string, StoredAnsweredDecision>;
  revisions?: Record<string, string>;
  /** By index, the revision with which the person put an item off by "Not now", or let the agent wait for their step. It counts while that is the newest. */
  held?: Record<string, string>;
  /** By index, like `items`. An item stands in one of the two at most. */
  moved?: Record<string, MovedDecision>;
  /** Older clients could defer an untouched item without sending any version fields. */
  legacyPending?: number[];
}

// ---- Hash functions ----

/** The message padded to whole 64-byte blocks, as SHA-1 and SHA-256 both require. */
function paddedBlocks(input: string): DataView {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  return view;
}

/** SHA-1 hex digest of the UTF-8 text. A change marker for stored receipts, not a security measure. */
export function sha1Hex(input: string): string {
  const view = paddedBlocks(input);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);
  for (let offset = 0; offset < view.byteLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (n << 1) | (n >>> 31);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const next = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = next;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0')).join('');
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 hex digest of the UTF-8 text. Equal to Node's `createHash('sha256')`, and usable without HTTPS. */
export function sha256Hex(input: string): string {
  const view = paddedBlocks(input);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < view.byteLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

/** Deterministic FNV-1a 32-bit hex hash of a text value (safe in non-secure contexts). */
export function simpleTextHash(input: string): string {
  const normalized = input.replace(/\r\n/g, '\n');
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// ---- Decisions ----

/** Version of a decision as the operator saw it: its question, context and default. One that a plan worded has it from what it was read from. */
export function hashDecisionItem(
  item: Pick<NeedsOperatorItem, 'ask' | 'defaultAction' | 'mark'> & { context?: string | null }
): string {
  return item.mark ?? sha1Hex(
    `${item.ask.trim()}|${(item.context ?? '').trim()}|${(item.defaultAction ?? '').trim()}`
  ).slice(0, 16);
}

/** Legacy pre-context case-insensitive item hash, accepted only when migrating stored receipts. */
export function legacyHashDecisionItem(
  item: Pick<NeedsOperatorItem, 'ask' | 'defaultAction'>
): string {
  return sha1Hex(
    `${item.ask.trim().toLowerCase()}|${(item.defaultAction ?? '').trim().toLowerCase()}`
  ).slice(0, 16);
}

// ---- Answers that the picked plan read in the message ----


/** The press that `offered` names. Null when this item has none of that name. */
export function offeredPress(
  reading: AskItem | undefined,
  offered: DecisionSelection['offered']
): Pick<OfferedAnswer, 'says' | 'effect' | 'confirm'> | null {
  if (!reading || offered === undefined) return null;
  if (offered === 'missing') return reading.missing && { says: reading.missing.says, effect: 'none', confirm: false };
  return (offered === 'default' ? reading.default : reading.answers[offered]) ?? null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** What the agent hears for an item that the person puts off, with the day on which they come back to it, if they gave one. */
export function putOffWords(until?: string | null): string {
  const day = new Date(`${until}T00:00:00.000Z`);
  if (!until || Number.isNaN(day.getTime())) return 'Not now. Do not act on this yet.';
  return `Not now, I come back to this on ${WEEKDAYS[day.getUTCDay()]} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}. Do not act on this yet.`;
}

/** So much of an agent's own words is enough for it to know them again. */
const KNOWN_BY = 80;

/** A link in Markdown, also one whose address the history reader hides in part. */
const LINKED = /\[((?:[^\][]|\[[^\][]*\])+)\]\((?:https?:\/\/|mailto:)(?:\[masked:[a-z-]+\]|\([^\s()]*\)|[^\s()[\]])*(?: "[^"]*")?\)/gi;

/** The start of some words, on one line, of a link only its words, and without a quotation mark, so nothing in them can end a quotation of them. */
function startOf(text: string): string {
  const words = text.replace(LINKED, '$1').replace(/["\u201c-\u201f\u00ab\u00bb]/g, "'").replace(/\s+/g, ' ').trim();
  return words.length <= KNOWN_BY ? words : `${words.slice(0, KNOWN_BY).replace(/\s+\S*$/, '')}...`;
}

/** The question of an item as the agent knows it: in its own words, never in the sentence that a plan made of them. */
export const askedWords = ({ ask, reading }: { ask: string; reading?: AskItem }): string => (reading ? startOf(reading.quote) : ask);

/** What the agent hears once a message to a person went out. A text that the person changed goes back as a whole. */
export function sentWords(to: string | null, text: string, changed = false): string {
  const sent = `I sent ${to ? `${to} ` : ''}`;
  return changed ? `${sent}this text: “${text.trim()}”` : `${sent}your text “${startOf(text)}”`;
}

/** The number that the person sees on an item: the one that the agent gave it. Null when a plan read that it gave none. */
export const shownNumber = ({ itemNumber, reading }: Pick<NeedsOperatorItem, 'itemNumber' | 'reading'>, index: number): number | null =>
  (reading ? reading.number : itemNumber ?? index + 1);

/**
 * How a reply says which item it is for: by the number that the agent gave it, or by the agent's own words where it has none
 * or shares it. '' for the only one.
 */
export function itemPrefix(
  item: Pick<NeedsOperatorItem, 'ask' | 'itemNumber' | 'sharesNumber' | 'reading'>, index: number, several: boolean
): string {
  const { reading } = item;
  if (!several && !reading?.oneOfSeveral) return '';
  const number = shownNumber(item, index);
  if (number !== null && !(reading ?? item).sharesNumber) return `${number}. `;
  return `${number === null ? 'On' : `${number},`} “${startOf(reading?.quote ?? item.ask)}”${reading?.nth ? ` (${reading.nth})` : ''}: `;
}

/** An answer that names its item by the agent's own words, as `itemPrefix` writes it: `On “…”: ` or `2, “…” (1): `. */
const QUOTED_LINE = /^(?:On|(\d{1,3}),) “([^”]+)”(?: \((\d+)\))?: (\S.*)$/;

/** Which item such a line is for, and what it says of it. Null when it names none of them, or more than one. */
export function quotedAnswer(items: readonly Pick<NeedsOperatorItem, 'ask' | 'itemNumber' | 'reading'>[], line: string): { index: number; words: string } | null {
  const [, number, quote, nth, words] = QUOTED_LINE.exec(line) ?? [];
  const named = items.flatMap((item, index) => {
    const { ask, reading } = item;
    if (!quote || startOf(reading?.quote ?? ask) !== quote || (number && shownNumber(item, index) !== Number(number))) return [];
    return nth && reading?.nth && reading.nth !== Number(nth) ? [] : [{ index, words }];
  });
  return named.length === 1 ? named[0] : null;
}

/** What an `offered` answer says to the agent, without the name of its item. Null when the item has no such answer. */
export function offeredWords(
  { reading }: Pick<NeedsOperatorItem, 'reading'>,
  { offered, overrideText }: Pick<DecisionSelection, 'offered' | 'overrideText'>
): string | null {
  const press = offeredPress(reading, offered);
  if (!press) return null;
  const message = typeof offered === 'number' && reading!.answers[offered].sent && reading!.brings.find(({ what }) => what === 'message');
  if (!message || !overrideText?.trim()) return press.says;
  const [sent, changed] = [sentWords(message.to, message.text), sentWords(message.to, overrideText, true)];
  return press.says.includes(sent) ? press.says.replace(sent, () => changed) : changed;
}

// ---- A default that several questions share ----

/** Two defaults are one when these are the same, letter by letter. Blanks and the last full stop aside, any mark can be part of a name, as in "logs/*.log". */
export const defaultKey = (words: string): string => words.replace(/\s+/g, ' ').trim().replace(/ ?\.$/, '');

/** The same for a default that can stand once for several questions. Of one that was cut nobody knows how it goes on. */
export const sharedDefaultKey = (words: string): string => (/(?:\.\.\.|\u2026)$/.test(words.trim()) ? '' : defaultKey(words));

/** A line of a reply. `takes`: the default of the agent that it approves, if it does, and `shown` the same where a reply leaves a link of it out. */
export interface ReplyLine { prefix: string; line: string; takes: string | null; shown?: string }

/** So many letters of a default stand in a reply where all of it would not be read as an answer. */
const LONGEST_START = 120;

/**
 * What a reply says for the first of several questions with the same default. Every machine that reads the thread takes it for an answer:
 * also to a step of the person, to a default that only waits, and to one with words in which an answer would leave something open. Of
 * such a default only the start is there, as far as it is plain.
 */
function takesProposal(words: string): string {
  const all = `Take your proposal: ${words.replace(/\s+/g, ' ').trim()}`;
  if (!mayMeanMore(all)) return all;
  const start = words.slice(0, LONGEST_START).split(/\s+/).slice(0, -1);
  while (start.length > 0 && mayMeanMore(start.join(' '))) start.pop();
  const from = start.join(' ').replace(/[\s"“”.,;:]+$/, '');
  return start.length > 2 ? `Take your whole proposal, from “${from}” on.` : 'Take your proposal as you wrote it.';
}
/** The same for each further question. It stands right behind that one, so "this" is clear. */
const TAKES_IT_TOO = 'Take this proposal too.';

/** The lines of a reply, each default in its words once. The other questions that take it stand right behind it. */
export function defaultsOnce(lines: readonly ReplyLine[]): string[] {
  const keyOf = ({ prefix, takes }: ReplyLine) => (prefix && takes ? sharedDefaultKey(takes) : '');
  return lines.flatMap((one, at) => {
    const key = keyOf(one);
    const others = key ? lines.filter((other, place) => place !== at && keyOf(other) === key) : [];
    if (!others.length) return [one.line];
    if (lines.indexOf(others[0]) < at) return [];
    return [`${one.prefix}${takesProposal(one.shown ?? one.takes!)}`, ...others.map(({ prefix }) => `${prefix}${TAKES_IT_TOO}`)];
  });
}

// ---- Questions T3 asks through its own prompt ----

export interface RuntimeQuestion {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

function text(value: unknown, limit = 4000): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

// The option description can change what a choice means. Keep it in both
// the displayed question and the hash, including the legacy empty string.
function normalizeRuntimeOption(raw: unknown) {
  const option = record(raw);
  return {
    label: text(option.label ?? option.value ?? raw, 500),
    description: text(option.description, 1000),
  };
}

export function normalizeRuntimeQuestions(raw: unknown): RuntimeQuestion[] {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, index) => {
    const item = record(entry);
    const question = text(item.question ?? item.prompt ?? item.title ?? entry);
    if (!question) return [];
    const options = (Array.isArray(item.options) ? item.options : []).map(normalizeRuntimeOption).filter((opt) => opt.label);
    return [{
      id: text(item.id, 500) || String(index + 1),
      header: text(item.header, 200),
      question,
      options,
      multiSelect: item.multiSelect === true || item.is_multi_select === true,
    }];
  });
}

/** Deterministic SHA-256 hash of normalized pending user-input questions (used for stale-question 409 guards). */
export function computeQuestionsHash(questions: readonly RuntimeQuestion[]): string {
  const canonical = questions.map((q, index) => ({
    id: text(q.id, 500) || String(index + 1),
    header: text(q.header, 200),
    question: text(q.question, 4000),
    multiSelect: q.multiSelect === true,
    options: (Array.isArray(q.options) ? q.options : []).map(normalizeRuntimeOption),
  }));
  return sha256Hex(JSON.stringify(canonical));
}

// ---- Words ----

/**
 * Hash of the words a card asks with, which an answer names. The card of a very long question has only the start and
 * the end of it, and the agent can change what is between them, so such a card brings a hash of all of it.
 */
export function askTextHash({ body, metadata }: Pick<InboxCard, 'body' | 'metadata'>): string {
  if (typeof metadata.sourceTextHash === 'string' && metadata.sourceTextHash) return metadata.sourceTextHash;
  return (metadata.environment as Partial<EnvironmentSource> | undefined)?.textHash ?? sha256Hex(body);
}

// ---- Drafts ----

/** Hash of a draft body that ignores differences in whitespace. */
export function normalizeDraftReceiptBodyHash(body: string): string {
  return sha256Hex(body.trim().replace(/\s+/g, ' '));
}

/** True when `hash` was taken from this draft, with or without its original whitespace. */
export function matchesDraftBodyHash(text: string, hash: string): boolean {
  const expected = hash.toLowerCase().replace(/^sha256:/, '');
  return sha256Hex(text) === expected ||
    normalizeDraftReceiptBodyHash(text) === expected;
}
