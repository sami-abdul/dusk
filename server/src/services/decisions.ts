import { ALL_ANSWERED, asksTwice, PLAIN_ANSWERS, type AskItem, type AskRead, type Needed } from '@dusk/shared/types';
import {
  askedWords,
  hashDecisionItem,
  itemPrefix,
  legacyHashDecisionItem,
  offeredPress,
  offeredWords,
  putOffWords,
  shownNumber,
  type DecisionChoice,
  type DecisionSelectionInput,
  type StoredAnsweredDecision,
  type StoredAnsweredDecisionsState,
} from '@dusk/shared/decisions';
import { movesItem } from '@dusk/shared/moves';
import { dueItems, isPutOff } from '@dusk/shared/sorting';
import { laterDay } from '../answers/question.js';
import { allItems, asksOf, laidOn } from '../asks/laid.js';
import { calmPriority, headingOfDefault, ownWords } from '../collectors/closing-card.js';
import { cardDeadline } from '../collectors/deadlines.js';
import { classifyDefaultAction, inferCardKindAndPriority, type ParsedClosingBlock } from '../collectors/t3.js';
import { cleanMaskedText, hasMaskedLink, matchesCleanedMaskedText, stripMaskedMarkdownLinks } from '../collectors/t3-sign-in-links.js';
import { endOfPersonDay, personClock, personToday } from '../person-time.js';
import type { InboxCard, NeedsOperatorItem, Priority } from '../types.js';
import {
  agreesToWait, doneAnswerText, isImplicitReferenceApproval, ownDefault, proposedDefaultAction, requiresExplicitAnswer, waitsForTheirWord, whatComesThen,
} from './decision-policy.js';
import { wordsToSay } from '@dusk/shared/words-to-say';
import { resolveUploadedAttachmentPath } from './media.js';

export { hashDecisionItem, legacyHashDecisionItem };
export type {
  DecisionChoice, DecisionSelectionInput, StoredAnsweredDecision, StoredAnsweredDecisionsState,
};

export interface DecisionRequestPayload {
  decisions: DecisionSelectionInput[];
  clientRequestId?: string;
  note?: string;
  lane?: 'min' | 'max' | null;
  attachments?: { path: string }[];
  markDone?: boolean;
  expectedAskMessageId?: string | null;
  /** The items that the person answered in the note, so the message has their answers already. Never from a page. */
  typed?: readonly number[];
  /** The items that the person moves to another day in the same message, whatever they pressed there. They stay open. Never from a page. */
  moved?: readonly number[];
  /** The items that the words of the message are read for, such as "Move the others to Tuesday next week". Never from a page. */
  toRead?: readonly number[];
  /** The words of the message may move an item although it has an answer. The card stays open until they are read. Never from a page. */
  mayMove?: boolean;
  /** The questions of the row that it was sent from, on a card whose questions stand under several days. */
  questions?: readonly number[];
  /** Answers to words of the agent that the card shows as other questions by now. Never from a page. */
  named?: readonly NamedAnswer[];
  /** Where the page had the question of an answer, by its place now, when that is another one. Never from a page. */
  seenAt?: Readonly<Record<number, number>>;
  /** One of the answers found its question by the agent's words, so it goes to no other text of the message. Never from a page. */
  onlyThisText?: true;
}

/** An answer in the person's own words, or "Not now", to something that is no question of its own any more. */
export interface NamedAnswer extends Pick<DecisionSelectionInput, 'choice' | 'overrideText' | 'until'> {
  /** Its place among the other answers. */
  index: number;
  /** Its place and its label on the page. */
  seenAt: number;
  expectedLabel?: string;
  /** The agent's words that the person had before them, and the number of their question. */
  asked: NeedsOperatorItem;
  /** The questions that it settles or puts off. The message has their answer in the one line for all of it, and `decisions` has each. */
  settles: readonly number[];
  /** The questions that also ask something else. */
  touches: readonly number[];
}

type DecisionProgress = StoredAnsweredDecisionsState & { revisions: Record<string, string> };

export interface DecisionCompositionResult {
  ok: true;
  message: string;
  /** The same as it went out for the reading that the page has. */
  asSeen: string;
  allResolved: boolean;
  nextAnsweredDecisions: DecisionProgress;
  summaryLines: string[];
}

export interface DecisionCompositionError {
  ok: false;
  status: 400 | 409;
  error: string;
}

/**
 * The same answers as they went out before a plan read the card. Each says which question it is for by the label that this had then:
 * the plan can find that the agent gave it no number.
 */
export function withOlderLabels(message: string, items: InboxCard['items'], before: InboxCard['items'], indices: readonly number[]): string {
  const lines = message.split('\n');
  // Where each one stands is looked for in the message as it is, since the older label of one can be the label of another now.
  const places = indices.filter((one) => one < before.length).map((index) => {
    const label = itemPrefix(items[index], index, items.length > 1);
    return { index, label, at: label ? lines.findIndex((line) => line.startsWith(label)) : -1 };
  });
  for (const { index, label, at } of places) {
    if (at >= 0) lines[at] = itemPrefix(before[index], index, before.length > 1) + lines[at].slice(label.length);
  }
  return lines.join('\n');
}

/** `answer`: what the item has now. */
export function staleDecisionError(itemNumber: number, answer?: StoredAnsweredDecision): DecisionCompositionError {
  return {
    ok: false,
    status: 409,
    error: answer?.whose === 'agent'
      ? `The agent wrote “${answer.text.slice(0, 80)}” about question ${itemNumber} meanwhile. Look at it again before you send this.`
      : answer?.by === 'words'
      ? `You wrote “${answer.text.slice(0, 80)}” about question ${itemNumber} meanwhile. Look at it again before you send this.`
      : `Question ${itemNumber} was answered or changed meanwhile. Look at it again before you send.`,
  };
}

/**
 * Whether the person pressed after they wrote the words that a plan read as this answer. Their page may not have heard of it yet.
 * What the agent wrote they may not have seen.
 */
export const isPressedAfter = (answer: StoredAnsweredDecision | undefined, pressedAt: number | null): boolean =>
  answer?.by === 'words' && answer.whose !== 'agent' && pressedAt !== null && pressedAt > Date.parse(answer.answeredAt);

type OnCard = Pick<NeedsOperatorItem, 'ask'> & Partial<Pick<NeedsOperatorItem, 'context' | 'defaultAction'>>;

/** The words of a text without its marks, between two spaces. */
export const plain = (text: string | null | undefined): string => ` ${(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
/** Whether a card said these words with one of its questions, such as a point that has a question of its own since. */
const stoodIn = ({ ask, context, defaultAction }: OnCard, words: string): boolean =>
  words.trim() !== '' && [ask, context, defaultAction].some((text) => plain(text).includes(words));

/**
 * Where each question of an ask stood on its card, when an older version took other questions from the same text of the agent: the one with
 * the same words of its own, or the only one there was, if it said them. -1 for none.
 */
export function placesBefore(before: readonly OnCard[], now: readonly OnCard[]): number[] {
  const [was, is] = [before, now].map((items) => items.map(({ ask }) => ask.trim()));
  const isOnce = (all: readonly string[], words: string) => all.indexOf(words) >= 0 && all.indexOf(words) === all.lastIndexOf(words);
  return is.map((words) => (isOnce(was, words) && isOnce(is, words) ? was.indexOf(words)
    : was.length === 1 && (is.length === 1 || stoodIn(before[0], plain(words))) ? 0 : -1));
}

/**
 * Whether a card showed every question that its message has now. An older version may have stopped before one, and then nobody has seen it.
 * A card without a list showed the message itself. One that goes on from a question of the card is the same, unless that is there too.
 */
export function showedAll(before: readonly OnCard[], now: readonly OnCard[]): boolean {
  const asks = now.map(({ ask }) => plain(ask));
  return !before.length || asks.every((words, i) => before.some((item) => stoodIn(item, words) ||
    (item.ask.trim() !== '' && words.includes(plain(item.ask)) && !asks.some((other, k) => k !== i && other === plain(item.ask)))));
}

/**
 * What the person did with each question of a card, also with those that only a plan found. `previousItems`: the questions it had
 * until now. `isSameText`: the message has the text that they saw on it, and only the rules read it another way.
 */
export function extractDecisionProgress(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>,
  previousItems = card.items,
  isSameText = false
): DecisionProgress {
  const progress: DecisionProgress = { askMessageId: card.askMessageId ?? null, items: {}, revisions: {} };
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return progress;

  // Older flat records have neither an ask binding nor a separate revision map.
  const state = 'items' in raw && raw.items && typeof raw.items === 'object'
    ? raw as StoredAnsweredDecisionsState : null;
  if ((state?.askMessageId ?? null) !== progress.askMessageId) return progress;
  const entries = state?.items ?? (raw as Record<string, StoredAnsweredDecision>);

  const items = allItems(card);
  const remapping = previousItems !== card.items;
  const before = remapping ? allItems({ ...card, items: previousItems }) : items;
  const prevHashes = remapping ? before.map((item) => hashDecisionItem(item)) : null;
  const nextHashes = items.map((item) => hashDecisionItem(item));
  const prevHashCounts = new Map<string, number>();
  const nextHashCounts = new Map<string, number>();
  if (remapping && prevHashes) {
    for (const h of prevHashes) prevHashCounts.set(h, (prevHashCounts.get(h) ?? 0) + 1);
    for (const h of nextHashes) nextHashCounts.set(h, (nextHashCounts.get(h) ?? 0) + 1);
  }
  const [was, is] = [before, items].map((all) => all.filter(({ after }) => after === undefined));
  const places = remapping && isSameText ? placesBefore(was, is) : [];

  for (let i = 0; i < items.length; i++) {
    const expectedHash = nextHashes[i];
    let srcIdx = i;
    if (remapping && prevHashes) {
      if (before[i] && prevHashes[i] === expectedHash) {
        srcIdx = i;
      } else if (prevHashCounts.get(expectedHash) === 1 && nextHashCounts.get(expectedHash) === 1) {
        // Carry over saved receipts and deferral revisions when parser cleanup removes an
        // informational row and shifts remaining items, ONLY when the question+default pair is unique.
        srcIdx = prevHashes.indexOf(expectedHash);
      } else if (places[i] >= 0) {
        srcIdx = places[i];
      } else {
        continue;
      }
    }
    const storedHash = prevHashes?.[srcIdx] ?? expectedHash;
    const stored = entries[srcIdx];
    const moved = stored ? undefined : state?.moved?.[srcIdx];
    if (moved?.itemHash === storedHash) (progress.moved ??= {})[i] = { ...moved, itemHash: expectedHash };
    const revision = state?.revisions?.[srcIdx] ?? stored?.answeredAt;
    if (!stored && !revision) continue;
    const legacyHash = legacyHashDecisionItem(before[srcIdx] ?? items[i]);
    if (stored?.itemHash && stored.itemHash !== storedHash && stored.itemHash !== legacyHash) {
      continue;
    }
    // The words of a default that names no step are not in the hash. Who agreed with other ones has not answered these.
    const step = items[i].hasDefault && proposedDefaultAction(items[i].defaultAction);
    if (stored?.choice === 'default' && storedHash === expectedHash && !step && stored.text !== (ownDefault(items[i])?.text ?? '')) continue;
    if (typeof revision === 'string' && revision) progress.revisions[i] = revision;
    if (!stored && state?.held?.[srcIdx] === revision) (progress.held ??= {})[i] = revision!;
    if (!stored || typeof stored !== 'object') {
      if (Array.isArray(state?.legacyPending) && state.legacyPending.includes(srcIdx)) {
        (progress.legacyPending ??= []).push(i);
      }
      continue;
    }
    progress.items[i] = {
      ...stored,
      itemHash: expectedHash,
      itemNumber: shownNumber(items[i], i) ?? i + 1,
    };
  }
  return progress;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A day as a deadline, also one from which on the person is needed. */
function asDeadline({ day, at }: Needed): Pick<NeedsOperatorItem, 'deadlinePkt' | 'deadlineAt'> {
  const [, month, date] = day.split('-').map(Number);
  return { deadlineAt: at ?? endOfPersonDay(day), deadlinePkt: `${date} ${MONTHS[month - 1]}${at ? ` ${personClock(Date.parse(at))}` : ''}` };
}

type DaysOf = Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>;
/** The days that a plan read for what a card asks now. */
const daysRead = ({ askMessageId, metadata }: DaysOf): Pick<AskRead, 'needed' | 'undated'> => {
  const read = metadata?.askRead as AskRead | undefined;
  return read && (read.askMessageId ?? null) === (askMessageId ?? null) ? read : { needed: {} };
};

/**
 * The items of a card with the days on which the person is needed, as `card.metadata` has them: the ones that the picked plan
 * read in the conversation, and before these the ones that the person gave. The dates that the rules found stay stored as they
 * are, so that they are back once a day is taken off again.
 */
export function withTheirDays(card: DaysOf): InboxCard['items'] {
  const isMoved = Boolean((card.metadata?.answeredDecisions as Partial<StoredAnsweredDecisionsState> | undefined)?.moved);
  const { needed: read, undated = {} } = daysRead(card);
  if (!isMoved && !Object.keys(read).length && !Object.keys(undated).length) return card.items;
  const { moved } = isMoved ? extractDecisionProgress(card) : {};
  return card.items.map((item, index) => {
    const mark = hashDecisionItem(item);
    const planned = read[index]?.itemHash === mark && !read[index].takenBack ? read[index] : null;
    if (!moved?.[index]) {
      if (!planned) return undated[index] === mark ? { ...item, deadlinePkt: null, deadlineAt: null } : item;
      const { itemHash: _, deadlinePkt, deadlineAt, ...needed } = planned;
      return { ...item, needed, deadlinePkt, deadlineAt };
    }
    const { movedAt: _, itemHash: __, ...given } = moved[index];
    // The agent can have said at what time of that day it is.
    const needed = { ...given, at: given.at ?? (planned?.day === given.day ? planned.at : null) };
    return { ...item, needed, ...asDeadline(needed) };
  });
}

/**
 * A card with all that it asks, each with a day of its own, as its page shows it. The items that the rules filed know nothing of what
 * only a plan found, and where a plan took one apart they have the day of its first part alone.
 */
export const withAllAsks = (card: InboxCard): InboxCard =>
  (laidOn(card)?.more.length ? { ...card, items: withTheirDays({ ...card, items: allItems(card) }) } : card);

/**
 * When a card as a whole is due, once a plan has read a day for what it asks, or that there is none. Null leaves the time that it has. A
 * card without a list has no other place for a day. An answer writes this time anew by itself.
 */
export function dueByReading(card: InboxCard): Pick<InboxCard, 'dueAt' | 'defaultDeadlinePkt'> | null {
  const { needed, undated = {} } = daysRead(card);
  if (!Object.keys(needed).length && !Object.keys(undated).length) return null;
  const { items: answered, revisions, moved } = extractDecisionProgress(card);
  if (Object.keys(answered).length || Object.keys(revisions).length || moved) return null;
  if (card.items.length) return cardDeadline(card.items);
  const found = allItems(card);
  const items = withTheirDays({ ...card, items: found.length ? found : asksOf(card) })
    .map((item) => (item.deadlineAt || !item.needed ? item : { ...item, ...asDeadline(item.needed) }));
  const now = items.filter((item) => !item.deadlineAt && item.reading?.kind !== 'offer');
  return cardDeadline(now.length ? now : items);
}

export function extractValidAnsweredDecisions(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>
): Record<string, StoredAnsweredDecision> {
  return extractDecisionProgress(card).items;
}

export function isDecisionItemSensitive(
  item: Pick<NeedsOperatorItem, 'ask' | 'context' | 'defaultAction' | 'beside'>
): boolean {
  const classified = inferCardKindAndPriority(
    'NEEDS YOU',
    [item.ask, item.context, headingOfDefault(item), item.defaultAction].filter(Boolean).join('\n'),
    false
  );
  return classified.kind === 'auth_grant' || classified.kind === 'outbound_draft';
}

/** Agents ask for a merge all day, and another one takes it back. One in an ask that names what is live counts like anything that goes there. */
const withoutMerges = (text: string): string => text.replace(/\bmerg(?:e|es|ed|ing)\b/gi, 'join');
const NAMES_LIVE = /\b(?:prod|production|live|releas(?:e[sd]?|ing)|deploy|customers)\b/i;
/** "The site deploys from there by itself", "the page is published then" and "it goes live" say the same as "deploy it". */
const withPlainDeploys = (text: string): string =>
  text.replace(/\b(?:deploy(?:s|ed|ing|ments?)|publish(?:es|ed|ing)?|go(?:es|ing)? live)\b/gi, 'deploy');

/**
 * Where a question names what it asks for, which the rules look for at the start of a text: at the start of the question, as in
 * "All is ready. Send it?", or behind words that ask for leave, as in "Shall I delete it?" and "if I may delete it".
 */
const ASKS_FOR = new RegExp(
  '(?<=[.!?:;]\\s+)(?=[^.!?]*\\?)|' +
  '\\b(?:(?:shall|should|may|can|could) (?:i|we)|(?:i|we) (?:shall|should|may|can|could)|(?:want|like) (?:me|us) to|' +
  '(?:ok|okay|fine|alright|ready)(?: for (?:me|you|us))? (?:to|if (?:i|we)))' +
  '(?: (?:now|also|then|still|already|just|simply|please|go ahead and))*\\s+',
  'i'
);
const whatItAsksFor = (asked: string): string[] => asked.split(ASKS_FOR);

/** Whether `does` may reach somebody, cost money or go live, or cannot be taken back, where it answers `asked`. `beside`: more words that can say where a merge goes. */
function isFinal(does: string, asked: string, beside = asked): boolean {
  const said = NAMES_LIVE.test(withPlainDeploys(`${does} ${beside}`)) ? withPlainDeploys : (text: string) => withoutMerges(withPlainDeploys(text));
  // The whole question goes along each time, because a default can name one of its options.
  return [asked, ...whatItAsksFor(asked).map((what) => `${what} ${asked}`)].some((about) => !classifyDefaultAction(said(does), said(about)).reversible);
}

// A later step can be final too, as in "archive the logs and, after verification, delete them".
const FINAL_STEP = /\b(?:(?:delet|remov|eras|wip|purg|revok|overwrit|charg)(?:e[sd]?|ing)|drop(?:s|ped|ping)?|(?:destroy|discard|deploy|refund)(?:s|ed|ing)?|publish(?:es|ed|ing)?)\b/i;

/**
 * Whether the default of an item, or else a yes to it, may reach somebody, cost money or go live, or cannot be taken back, as far
 * as its words tell. Where no plan has read the item, only the page asks once more for it.
 */
export const wordsAskOnceMore = (
  { ask, context, beside, defaultAction, hasDefault }: Pick<NeedsOperatorItem, 'ask' | 'context' | 'beside' | 'defaultAction' | 'hasDefault'>
): boolean => {
  // One that only waits has no button, so the yes counts.
  const acts = hasDefault && !waitsForTheirWord(defaultAction);
  return (acts && FINAL_STEP.test(defaultAction)) ||
    isFinal((acts && proposedDefaultAction(defaultAction)) || PLAIN_ANSWERS.yes, [ask, context, headingOfDefault({ beside })].filter(Boolean).join(' '));
};

/** Where a second clause, a receiver, a place or an amount begins. */
const GOES_FURTHER =
  '(?:and|or|but|so|then|also|plus|while|when|once|after|before|until|till|if|unless|because|since|as|which|who|whose|that|where|it|them|me|you|him|her|us|they|we|to|with|without|for|from|by|on|onto|in|into|at|via|through|over|' +
  'per|about|among|towards|against|past|using|costs?|worth|euros?|dollars?|pounds?|cents?|rupees?)';
const WORD = `(?!${GOES_FURTHER}\\b)(?:[a-z][a-z'-]*|[A-Z]{2,5})`;
const THING = `(?:it|this|that|them|both|(?:(?:this|that) )?${WORD}(?: ${WORD}){0,4})`;
/**
 * One piece of work in the agent's own files, and not a word beside it: "to have the repair built", "and I fix it". A list of what may not
 * follow would always miss one, so whatever else stands there makes the word ask once more.
 */
const ONLY_OWN_WORK = new RegExp(
  "^(?:to|and|then|so|so that) (?:(?:I|we|it|the agent)(?:'ll| will)? )?(?:(?:then|also|just) )?(?:" +
  `(?:build|fix|repair|test|check|review|draft|rewrite|refactor|rename|compare|investigate|prepare|sketch|measure)s?(?: ${THING})?|` +
  `(?:have|get|see) ${THING} (?:built|fixed|repaired|tested|checked|reviewed|drafted|written|rewritten|refactored|renamed|compared|investigated|prepared|sketched|measured))[.!]?$`
);

/** The words in quotation marks that an ask wants to hear. One asks once more unless all that the agent says behind it is one piece of its own work. */
export function wordsOffered(item: NeedsOperatorItem): Pick<NeedsOperatorItem, 'words'> {
  const isTheirs = isDecisionItemSensitive(item);
  const words = wordsToSay(item.ask).map(({ does, more, ...word }) => ({
    ...word,
    confirm: isTheirs || Boolean(more) || !ONLY_OWN_WORK.test(does.replace(/[\u2018\u2019]/g, "'")) || NAMES_LIVE.test(withPlainDeploys(`${item.ask} ${item.context ?? ''}`)) ||
      wordsAskOnceMore({ ...item, defaultAction: does.replace(/^\W*(?:to|and|then)\s+/i, ''), hasDefault: true }),
  }));
  return words.length ? { words } : {};
}

// Done reports the person's own step. Only what the agent does afterwards can need confirmation.
export function doneAsksOnceMore({ ask, reading, context }: Pick<NeedsOperatorItem, 'ask' | 'reading' | 'context'>): boolean {
  const all = [ask, reading?.quote, context].join('\n');
  return whatComesThen(all).some((next) => isFinal(proposedDefaultAction(next) || PLAIN_ANSWERS.yes, '', all));
}

/** A question to which a "No" sets something off, because it is about holding back or about what speaks against it. */
const HOLDS_BACK = /\b(?:hold|keep|stop|cancel|wait|paus|defer|delay|postpon|skip|leave|object|against\b|mind\b|not\b|without|don['\u2019]?t\b)/i;

/**
 * Whether an answer that was read asks for one more press. The plan can say so by what the answer sets off, and the rules
 * by the words of the item: a message to somebody, an access, or something that cannot be taken back. What the plan says
 * never takes away what the rules know. `sensitiveCard`: the whole card is a draft or an access.
 */
export function asksOnceMore(
  { ask, context, defaultAction, beside, reading }: Pick<NeedsOperatorItem, 'ask' | 'context' | 'defaultAction' | 'beside' | 'reading'>,
  offered: DecisionSelectionInput['offered'],
  sensitiveCard = false
): boolean {
  const press = offeredPress(reading, offered);
  if (!reading || !press || offered === 'missing') return false;
  if (asksTwice(press.effect)) return true;
  let does = press.says;
  if (typeof offered === 'number') {
    if (reading.answers[offered].sent) return false;
    if (/^done\.?$/i.test(does)) return doneAsksOnceMore({ ask, reading, context });
    // Any other word can stand for more than it says: "use option B", or "go" for a step after which the agent sends it.
    if ([PLAIN_ANSWERS.no, PLAIN_ANSWERS.noToAll, PLAIN_ANSWERS.noAsRecommended].some((no) => no === does) && !HOLDS_BACK.test(reading.quote)) return false;
  } else {
    does = reading.default!.does;
    if (reading.default!.waits && (!proposedDefaultAction(does) || waitsForTheirWord(does))) return false;
  }
  return sensitiveCard || isDecisionItemSensitive({ ask: `${ask}\n${reading.quote}`, context, beside, defaultAction: `${defaultAction}\n${does}` }) ||
    [ask, reading.quote].some((asked) => wordsAskOnceMore({ ask: asked, context, beside, defaultAction: does, hasDefault: true }));
}

/**
 * Whether only the person can do what an item names, by its words or because the whole card is a draft or an access. The rules take a card
 * for an access when a sign-in is named anywhere in it, so that says nothing of an item that a plan has read.
 */
export const isTheirStep = (card: Pick<InboxCard, 'kind' | 'items'>, item: NeedsOperatorItem): boolean =>
  isDecisionItemSensitive(item) || ((card.kind === 'outbound_draft' || (card.kind === 'auth_grant' && !item.reading)) && !card.items.some(isDecisionItemSensitive));

/** What was read of an item, with `confirm` at each answer that asks once more by the rules of today. */
export function withSecondPresses(card: Pick<InboxCard, 'kind' | 'items'>, item: NeedsOperatorItem & { reading: AskItem }): AskItem {
  const { reading } = item;
  const confirm = (offered: DecisionSelectionInput['offered']) => ({ confirm: asksOnceMore(item, offered, isTheirStep(card, item)) });
  return {
    ...reading,
    answers: reading.answers.map((answer, place) => ({ ...answer, ...confirm(place) })),
    default: reading.default && { ...reading.default, ...confirm('default') },
  };
}

// Keep the original item indices for subsequent decisions and stale-ask checks.
export function remainingDecisionSummary(card: InboxCard) {
  const { items: answered, revisions, moved } = extractDecisionProgress(card);
  // Reopening the last answer must also restore the first ask and full count.
  if (!Object.keys(answered).length && !Object.keys(revisions).length && !moved && card.remainingCount === undefined) return null;
  // What only a plan found counts too, in the words of the agent like all others.
  const items = withTheirDays({ ...card, items: allItems(card) });
  const remaining = items.filter((_, i) => !answered[String(i)]);
  // What the person moved to a later day is not pressing until then, and the card is about the others.
  const waiting = remaining.filter((item) => !isPutOff(item));
  const first = waiting[0] ?? remaining[0];
  const earliest = dueItems(remaining).filter((item) => item.deadlineAt && Number.isFinite(Date.parse(item.deadlineAt)))
    .sort((a, b) => Date.parse(a.deadlineAt!) - Date.parse(b.deadlineAt!))[0];
  const classes = ownWords(items).flatMap((words, i) =>
    (waiting.includes(items[i]) ? [inferCardKindAndPriority('NEEDS YOU', words, false)] : []));
  const has = (asked: Priority) => classes.some(({ priority }) => priority === asked);
  const priority = calmPriority(
    card.metadata.closingState as ParsedClosingBlock['state'] | undefined,
    classes.some(({ kind }) => kind === 'auth_grant') ? 'auth_grant' : 'decision',
    has('urgent') || (earliest && Date.parse(earliest.deadlineAt!) <= Date.now()) ? 'urgent' : has('high') ? 'high' : 'normal'
  );
  const defaults = remaining.flatMap((item) => {
    const action = item.hasDefault && proposedDefaultAction(item.defaultAction);
    return action ? [remaining.length === 1 || item.itemNumber === undefined ? action : item.itemNumber + '. ' + action] : [];
  });
  const summary = first?.ask ?? ALL_ANSWERED;
  return {
    // One without items of the rules is known by its own words.
    ...(card.items.length > 0 && {
      title: (card.threadTitle ? card.threadTitle + ': ' : '') + summary.slice(0, 90),
      summary,
      recommendedDefault: defaults.join(' | ') || null,
    }),
    dueAt: earliest?.deadlineAt ?? null,
    defaultDeadlinePkt: earliest ? earliest.deadlinePkt : first?.deadlinePkt ?? null,
    remainingCount: remaining.length,
    priority,
    basePriority: priority,
  };
}

function unversionedSelection(payload: DecisionRequestPayload, selection: DecisionSelectionInput) {
  return !payload.clientRequestId && selection.expectedPriorAnsweredAt === undefined &&
    selection.expectedItemHash === undefined;
}

/** Apply only the selected indices, preserving other answers that arrived during dispatch. */
export function mergeDecisionProgress(
  card: InboxCard,
  payload: DecisionRequestPayload,
  current: DecisionProgress,
  selected: Pick<DecisionProgress, 'items' | 'revisions'>
): Pick<DecisionCompositionResult, 'allResolved' | 'nextAnsweredDecisions'> {
  const items = { ...current.items };
  const revisions = { ...current.revisions };
  const moved = { ...current.moved };
  const held = { ...current.held };
  const all = allItems(card);
  const legacyPending = new Set(current.legacyPending);
  for (const selection of payload.decisions ?? []) {
    const { index } = selection;
    revisions[index] = selected.revisions[index];
    if (selection.choice === 'hold' || selection.awaitOperator) held[index] = revisions[index];
    else delete held[index];
    if (selection.choice === 'hold' && selection.until !== undefined) {
      delete moved[index];
      if (selection.until) {
        moved[index] = {
          day: selection.until, at: null, is: 'from', quote: '', messageId: null, saidBy: 'person',
          movedAt: revisions[index], itemHash: hashDecisionItem(all[index]),
        };
      }
    }
    if (selected.items[index]) {
      items[index] = selected.items[index];
      delete moved[index];
    } else delete items[index]; // Deferred, moved or waiting for the operator. A day that they gave it before stays, unless they say so.
    // Only an entirely unversioned, never-answered flow can stay in legacy mode.
    if (!items[index] && unversionedSelection(payload, selection) &&
        (!current.revisions[index] || legacyPending.has(index))) {
      legacyPending.add(index);
    } else legacyPending.delete(index);
  }
  // Validation already requires a note or attachment when there are no items.
  return {
    allResolved: payload.markDone !== false && !payload.mayMove && all.every((_, index) => Boolean(items[index])),
    nextAnsweredDecisions: {
      askMessageId: card.askMessageId ?? null, items, revisions,
      ...(Object.keys(held).length ? { held } : {}),
      ...(Object.keys(moved).length ? { moved } : {}),
      ...(legacyPending.size ? { legacyPending: [...legacyPending].sort((a, b) => a - b) } : {}),
    },
  };
}

/** What the agent gets for an item on Hold. */
export const DEFERS = putOffWords();
/** The same with a day on which the person comes back to it. */
const DEFERS_UNTIL = /^Not now, I come back to this on [A-Za-z]+ \d{1,2} [A-Za-z]+\. Do not act on this yet\.$/;
/** Whether a line says no more than that, also from a computer whose Dusk was not updated yet. */
export const isHold = (words: string): boolean => words === DEFERS || words === 'Defer for now. Do not act on this yet.' || DEFERS_UNTIL.test(words);

/** The day in such a line, or null. It names no year, and it is within one from when it was written. */
export function heldUntil(words: string, writtenAt: string): string | null {
  if (!DEFERS_UNTIL.test(words)) return null;
  const first = Date.parse(`${personToday(new Date(writtenAt))}T00:00:00.000Z`);
  for (let days = 0; days <= 366; days += 1) {
    const day = new Date(first + days * 86_400_000).toISOString().slice(0, 10);
    if (putOffWords(day) === words) return day;
  }
  return null;
}

type Seen = Pick<DecisionSelectionInput, 'expectedAsk' | 'expectedContext' | 'expectedItemHash'>;
/** Whether an item has the hash that a page names. One that got it without the address of a link names it by all the words that it had before. */
const hasHash = (item: NeedsOperatorItem, { expectedItemHash }: Seen): boolean =>
  [item, { ...item, mark: undefined }].some((seen) => hashDecisionItem(seen) === expectedItemHash);
/** Whether an item is in the words that a page showed of it, as far as the page says. */
export function isAsSeen(item: NeedsOperatorItem, seen: Seen): boolean {
  const matched = hasHash(item, seen);
  return (matched || seen.expectedItemHash === undefined) && ([[item.ask, seen.expectedAsk], [item.context ?? '', seen.expectedContext]] as const)
    .every(([words, shown]) => shown === undefined || (matched && hasMaskedLink(words)) || matchesCleanedMaskedText(words, shown ?? ''));
}

/** `pressedAt`: when the person pressed, or null when nobody knows. */
export function validateAndComposeDecisions(
  card: InboxCard,
  payload: DecisionRequestPayload,
  uploadsDir: string,
  pressedAt: number | null = null
): DecisionCompositionResult | DecisionCompositionError {
  const note = (payload.note ?? '').trim();
  const rawAttachments = payload.attachments ?? [];
  const lane = payload.lane ?? null;

  // Reject stale ask versions BEFORE any dispatch when the client supplies expectedAskMessageId
  if (
    payload.expectedAskMessageId !== undefined &&
    (card.askMessageId ?? null) !== (payload.expectedAskMessageId ?? null)
  ) {
    return {
      ok: false,
      status: 409,
      error: 'The agent asks something new on this card. Look at it before you send.',
    };
  }

  // Validate and resolve canonical paths inside uploadsDir (never dispatch caller-supplied raw strings)
  const canonicalAttachmentPaths: string[] = [];
  for (const att of rawAttachments) {
    const canonical = resolveUploadedAttachmentPath(att.path, uploadsDir);
    if (!canonical) {
      return {
        ok: false,
        status: 400,
        error: 'Attachment path must be a valid uploaded file',
      };
    }
    canonicalAttachmentPaths.push(canonical);
  }

  const seenIndices = new Set<number>();
  const decisions = payload.decisions ?? [];
  const previous = extractDecisionProgress(card);
  let answeredAtMs = Date.now();
  for (const d of decisions) {
    if (d.index >= card.items.length && d.expectedAsk !== undefined) {
      return { ok: false, status: 409, error: 'The agent changed its questions meanwhile. Look at them again before you send.' };
    }
    if (!Number.isInteger(d.index) || d.index < 0 || d.index >= card.items.length) {
      return {
        ok: false,
        status: 400,
        error: `This card has no question ${d.index + 1}.`,
      };
    }
    const item = card.items[d.index];
    const itemNum = shownNumber(item, d.index) ?? d.index + 1;
    if (seenIndices.has(d.index)) {
      return {
        ok: false,
        status: 400,
        error: `Question ${itemNum} can have only one answer in a message.`,
      };
    }
    seenIndices.add(d.index);

    const revision = previous.revisions[d.index] ?? null;
    if (revision !== (d.expectedPriorAnsweredAt ?? null) && !isPressedAfter(previous.items[d.index], pressedAt) &&
        !(previous.legacyPending?.includes(d.index) && unversionedSelection(payload, d))) {
      return staleDecisionError(itemNum, previous.items[d.index]);
    }
    // An intentional change needs a fresh version even in the same clock tick.
    if (revision) {
      const previousMs = Date.parse(revision);
      if (previousMs >= answeredAtMs) answeredAtMs = previousMs + 1;
    }
    const press = d.choice === 'offered' ? offeredPress(item.reading, d.offered) : null;
    // A word that the page had as a button. It is a press, so what is known of it by now counts.
    if (d.quoted) {
      const says = (d.overrideText ?? '').trim().toLowerCase();
      const place = item.reading?.answers.findIndex((one) => one.says.toLowerCase() === says) ?? -1;
      const word = item.reading ? undefined : wordsOffered(item).words?.find((one) => one.says.toLowerCase() === says);
      if (d.choice !== 'override' || (place < 0 && !word)) return { ok: false, status: 409, error: `Question ${itemNum} offers other answers by now. Pick one again.` };
      if (!d.confirmed && (word ? word.confirm : asksOnceMore(item, place, isTheirStep(card, item)))) {
        return { ok: false, status: 409, error: `The answer to question ${itemNum} needs a second press by now. Pick it again.` };
      }
    }
    // A page that knows nothing of readings would take a default without the extra press that this one may ask for.
    const olderPage = item.reading && !d.awaitOperator && (d.choice === 'default' || d.choice === 'approve');
    if (olderPage || (d.choice === 'offered' && (!press || !card.askReading || d.reading !== card.askReading.id))) {
      return { ok: false, status: 409, error: `Question ${itemNum} offers other answers by now. Pick one again.` };
    }
    const defaultInfo = classifyDefaultAction(item.defaultAction, [item.ask, item.context, headingOfDefault(item)].filter(Boolean).join(' '));
    // A default that names no step, such as "wait". Agreeing with one that rests grants nothing and sends nothing to
    // anybody, so it answers a sign-in too, and never says that it was done. Only a page from before offers that.
    const own = ownDefault(item);
    const hasRealDefault = Boolean(item.hasDefault && defaultInfo.hasDefault) && !own?.rests;
    const agrees = own !== null && d.choice === 'default';
    if (d.choice === 'approve' && !hasRealDefault && !(own && d.awaitOperator)) {
      // Judge the same words as the page, but keep the original item for the hash and revision checks.
      const ask = cleanMaskedText(item.ask, d.expectedAsk);
      if (requiresExplicitAnswer(ask) || isImplicitReferenceApproval(ask)) {
        return {
          ok: false,
          status: 400,
          error: `Question ${itemNum} needs an answer in words. Write one, or say Not now to leave it open.`,
        };
      }
    }
    const effectiveReversible = Boolean(item.reversible) && defaultInfo.reversible;

    const requiresOperator = isTheirStep(card, item);
    if (!d.confirmed && ((press && asksOnceMore(item, d.offered, requiresOperator)) || (d.choice === 'done' && doneAsksOnceMore(item)))) {
      return { ok: false, status: 400, error: `The answer to question ${itemNum} reaches somebody else or cannot be taken back, so it needs a second press.` };
    }
    const itemHashMatched = hasHash(item, d);
    if (d.expectedItemHash !== undefined && !itemHashMatched) {
      return {
        ok: false,
        status: 409,
        error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
      };
    }

    if (d.awaitOperator) {
      // This sends a fixed wait instruction, never a grant or an outbound default. The page says which words of the agent it
      // showed for what happens next, and an older one says nothing of them.
      const shown = d.expectedDefaultAction?.trim();
      const words = hasRealDefault ? item.defaultAction.trim() : own?.text;
      if (!requiresOperator || d.choice !== 'approve' ||
          (shown !== '' && (shown === undefined || words === undefined || (!(itemHashMatched && hasMaskedLink(words)) && !matchesCleanedMaskedText(words, shown)))) ||
          payload.expectedAskMessageId === undefined) {
        return { ok: false, status: 409, error: `Question ${itemNum} is about a step of your own. Look at it again before you send.` };
      }
    } else if (agrees && (own.rests || !requiresOperator)) {
      if (d.expectedDefaultAction === undefined || (!(itemHashMatched && hasMaskedLink(own.text)) && !matchesCleanedMaskedText(own.text, d.expectedDefaultAction))) {
        return { ok: false, status: 409, error: `The default of question ${itemNum} changed meanwhile. Look at it again before you send.` };
      }
    } else if (d.choice === 'default' || d.choice === 'approve') {
      if (requiresOperator) {
        return {
          ok: false,
          status: 400,
          error: `Question ${itemNum} is about a step of your own. Say when you did it, or write an answer.`,
        };
      }
      if (!hasRealDefault && d.choice === 'default') {
        return { ok: false, status: 400, error: `Question ${itemNum} has no default to approve.` };
      }
      if (d.choice === 'default' && !effectiveReversible) {
        return {
          ok: false,
          status: 400,
          error: `The default of question ${itemNum} cannot be undone. Approve it, or write an answer.`,
        };
      }
      if (d.choice === 'approve' && !hasRealDefault) {
        // An explicit empty proposal distinguishes a staged approval of the ask
        // from accepting a concrete default that disappeared before Send.
        if (d.expectedDefaultAction !== '' || payload.expectedAskMessageId === undefined) {
          return { ok: false, status: 409, error: `Look at question ${itemNum} again before you approve it.` };
        }
      } else if (d.choice === 'approve') {
        const expectedDef = (d.expectedDefaultAction ?? '').trim();
        if (!expectedDef) {
          return {
            ok: false,
            status: 400,
            error: `The approval of question ${itemNum} has to name the default it approves.`,
          };
        }
        if (!(itemHashMatched && hasMaskedLink(item.defaultAction)) && !matchesCleanedMaskedText(item.defaultAction, expectedDef)) {
          return {
            ok: false,
            status: 409,
            error: `The default of question ${itemNum} changed meanwhile. Look at it again before you send.`,
          };
        }
      } else if (
        d.expectedDefaultAction !== undefined &&
        !(itemHashMatched && hasMaskedLink(item.defaultAction)) &&
        !matchesCleanedMaskedText(item.defaultAction, d.expectedDefaultAction)
      ) {
        return {
          ok: false,
          status: 409,
          error: `The default of question ${itemNum} changed meanwhile. Look at it again before you send.`,
        };
      }
    }

    if (!isAsSeen(item, d)) {
      return {
        ok: false,
        status: 409,
        error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
      };
    }
    const changedItemIndices = Array.isArray(card.metadata?.changedItemIndices)
      ? (card.metadata.changedItemIndices as unknown[]).filter((n): n is number => typeof n === 'number')
      : [];
    if (
      changedItemIndices.includes(d.index) &&
      d.expectedItemHash === undefined &&
      (d.expectedAsk === undefined || (Boolean((item.context ?? '').trim()) && d.expectedContext === undefined))
    ) {
      return {
        ok: false,
        status: 409,
        error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
      };
    }
  }

  const named = payload.named ?? [];
  const numbered = decisions.map((d) => ({ ...d, name: `question ${shownNumber(card.items[d.index], d.index) ?? d.index + 1}` }));
  for (const d of [...numbered, ...named.map((one) => ({ ...one, name: `“${askedWords(one.asked)}”` }))]) {
    // The day can have come since the press, when that waited for a computer, or already be here in the zone of this server.
    if (d.choice === 'hold' && d.until && d.until !== personToday() && !laterDay(d.until, null, new Date().toISOString())) {
      return { ok: false, status: 400, error: `Pick another day for ${d.name}. That one is over, or more than a year away.` };
    }
    if (d.choice === 'override' && !(d.overrideText ?? '').trim()) {
      return { ok: false, status: 400, error: `${d.name.replace(/^q/, 'Q')} needs the words of your answer.` };
    }
  }

  if (decisions.length === 0 && named.length === 0 && !note && canonicalAttachmentPaths.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'Select at least one decision or enter a reply note.',
    };
  }

  const sortedDecisions = decisions.slice().sort((a, b) => a.index - b.index);
  const nowIso = new Date(answeredAtMs).toISOString();
  const selected: Pick<DecisionProgress, 'items' | 'revisions'> = { items: {}, revisions: {} };

  const lines: { index: number; line: string; seen: { index: number; line: string } }[] = [];
  const isNamed = new Set(named.flatMap(({ settles }) => settles));

  for (const d of sortedDecisions) {
    const item = card.items[d.index];
    const itemNum = shownNumber(item, d.index) ?? d.index + 1;
    const numPrefix = itemPrefix(item, d.index, card.items.length > 1);
    let line = '';
    let storedText = '';

    if (d.awaitOperator) {
      line = `${numPrefix}I approve the plan. Wait for me to complete this step.`;
    } else if (d.choice === 'default') {
      const own = ownDefault(item);
      storedText = own?.text ?? item.defaultAction.trim();
      const shownText = hasMaskedLink(storedText) ? stripMaskedMarkdownLinks(storedText) : storedText;
      line = own?.rests
        ? agreesToWait(shownText, numPrefix ? itemNum : null)
        : numPrefix
          ? `${numPrefix}Default: ${shownText}`
          : `Go with your default: ${shownText}`;
    } else if (d.choice === 'approve') {
      const rawDefault = ownDefault(item)?.rests ? '' : proposedDefaultAction(item.defaultAction);
      storedText = rawDefault || (d.expectedDefaultAction?.trim() || 'Approved. Please proceed.');
      const shownDefault = rawDefault && hasMaskedLink(rawDefault) ? stripMaskedMarkdownLinks(rawDefault) : d.expectedDefaultAction?.trim();
      line = shownDefault ? `${numPrefix}Approved: ${shownDefault}` : `${numPrefix}${storedText}`;
    } else if (d.choice === 'override') {
      storedText = (d.overrideText ?? '').trim();
      // A line that moves its item says so from its first word, for every Dusk that reads the thread.
      const says = payload.moved?.includes(d.index) ? '' : 'Answer: ';
      line = payload.typed?.includes(d.index) ? '' : numPrefix ? `${numPrefix}${says}${storedText}` : storedText;
    } else if (d.choice === 'done') {
      // With the word that the agent asked for. One of several steps never goes out as "I did it", which another server
      // that reads the thread takes for all of them.
      storedText = doneAnswerText(item.ask, '');
      line = doneAnswerText(item.ask, numPrefix);
    } else if (d.choice === 'hold') {
      storedText = putOffWords(d.until);
      line = `${numPrefix}${storedText}`;
    } else if (d.choice === 'offered') {
      storedText = offeredWords(item, d)!;
      line = `${numPrefix}${stripMaskedMarkdownLinks(storedText)}`;
    }

    const { expectedLabel: label } = d;
    const says = payload.moved?.includes(d.index) ? '' : 'Answer: ';
    const seen = label === undefined || !line || (d.choice !== 'override' && d.choice !== 'hold') ? line
      : `${label}${d.choice === 'override' && label ? says : ''}${storedText}`;
    if (line && !isNamed.has(d.index)) lines.push({ index: d.index, line, seen: { index: payload.seenAt?.[d.index] ?? d.index, line: seen } });

    // Words that are read for it are from when it was pressed, and a later press would count more than they do.
    const before = Date.parse(previous.revisions[d.index] ?? '') || 0;
    selected.revisions[d.index] = (payload.mayMove || payload.toRead?.includes(d.index)) && pressedAt !== null
      ? new Date(Math.min(answeredAtMs, Math.max(pressedAt, before + 1))).toISOString() : nowIso;
    if (!payload.moved?.includes(d.index) && d.choice !== 'hold' && !d.awaitOperator && !(d.choice === 'offered' && d.offered === 'missing')) {
      selected.items[d.index] = {
        choice: d.choice,
        text: storedText,
        answeredAt: nowIso,
        itemHash: hashDecisionItem(item),
        itemNumber: itemNum,
      };
    }
  }

  for (const { index, asked, choice, overrideText = '', until, seenAt, expectedLabel } of named) {
    const says = choice === 'hold' ? putOffWords(until) : `${movesItem(overrideText) ? '' : 'Answer: '}${overrideText.trim()}`;
    const line = `${itemPrefix(asked, index, true)}${says}`;
    const seen = expectedLabel === undefined ? line : expectedLabel || choice === 'hold' ? `${expectedLabel}${says}` : overrideText.trim();
    lines.push({ index, line, seen: { index: seenAt, line: seen } });
  }
  const summaryLines = lines.sort((a, b) => a.index - b.index).map(({ line }) => line);

  const messageOf = (answers: readonly string[]) => [
    lane ? `${lane} lane` : '', answers.join('\n'), note,
    canonicalAttachmentPaths.length > 0 ? `Attached files:\n${canonicalAttachmentPaths.map((p) => `- ${p}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n').trim();
  return {
    ok: true,
    message: messageOf(summaryLines),
    asSeen: messageOf(lines.map(({ seen }) => seen).sort((a, b) => a.index - b.index).map(({ line }) => line)),
    ...mergeDecisionProgress(card, payload, previous, selected),
    summaryLines,
  };
}
