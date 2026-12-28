import { localClock } from '@/components/chat/grouping';
import { tomorrowLocalDate, type DecisionChoice, type DecisionSelection } from '@/lib/api';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { formatWhenChip, lacksSome, whenItemNeeded, type CardPart, type DueChipInfo } from '@/lib/urgency';
import {
  agreesToWait,
  asLabel,
  askedWords,
  doneAnswerText,
  isImplicitReferenceApproval,
  isPlainQuestion,
  itemPrefix,
  lineThatMovesIt,
  movesAway,
  movesItem,
  numberedAnswer,
  offeredPress,
  offeredWords,
  OBJECTION,
  ownDefault,
  proposedDefaultAction,
  putOffWords,
  readDefaultNote,
  requiresExplicitAnswer,
  shownNumber,
  stepAsksForWords,
  PLAIN_ANSWERS,
  RECOMMENDED,
  BROUGHT_NAMES,
  type AskItem,
  type DefaultNote,
  type Needed,
  type OwnDefault,
} from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';

/** What the server recorded for an item the operator already answered. */
export interface StoredAnswer {
  choice: DecisionChoice;
  text: string;
  answeredAt: string;
  /** No button was pressed: something the person wrote to the agent settled it, and `text` holds those words. */
  by?: 'words';
  /** Those words are the agent's: it wrote later that nothing waits there any more. */
  whose?: 'agent';
  /** The person closed the question, and the agent heard nothing of it. */
  closed?: boolean;
  /** Sent, but not known to have arrived. Until then it cannot be changed here. */
  onItsWay?: boolean;
}

/** What the agent says it will do with an item, and under which condition. */
export type ProposalKind = 'will' | 'needs_approval' | 'none';

/** Why an answer asks for a second press: it reaches somebody else, it cannot be taken back, or nobody can rule that out. */
export type Once = 'outside' | 'final' | 'unsure';

/** An answer that one press gives. */
export interface Press {
  choice: 'default' | 'approve' | 'done' | 'offered';
  /** With `offered`: which answer of the reading it is. `missing` asks for what the agent did not give. */
  offered?: DecisionSelection['offered'];
  label: string;
  /** What the agent gets for it, without the name of its question. */
  says: string;
  /** Set when it asks for a second press, with these reasons and its words on the card. */
  once?: Once;
  /** An ask that no plan has read, and the answer can count as a yes to it. The rules miss what some of those set off, so it is chosen first, and Send sends it. */
  unread?: true;
  /** It says that the person sent the text that the question brings, so that text can be changed first. */
  sent?: true;
  /** The agent says itself that it would take this one. */
  recommended?: true;
  /** The rules found it in the ask, and no plan has read that yet. */
  quoted?: true;
}

export interface RowModel {
  index: number;
  /** The number the agent gave the item, used in the reply ("2. Answer: ..."). */
  number: number;
  /** False when the agent gave it none. Then the card shows none either, because the agent would not know it. */
  numbered: boolean;
  /** Another question has the same number, so its answer goes out with the words of this one. */
  sharesNumber?: true;
  /** Only the plan found it, behind the question with this index, or before all with -1. */
  after?: number;
  ask: string;
  context: string | null;
  /** What the agent wrote near it that belongs to no ask. */
  beside?: string;
  defaultAction: string;
  hasDefault: boolean;
  reversible: boolean;
  requiresAnswer: boolean;
  proposal: ProposalKind;
  /** A default that names no step, such as "wait". `hasDefault` is false then. One that rests is no choice, and has no button. */
  own: OwnDefault | null;
  /** What makes its default the same as that of another row: the words of the agent, letter by letter, its time, and what a press on it asks and sends. */
  sameDefault?: string;
  /** With nothing to agree with: why the agent waits, or what it does by itself. */
  note: DefaultNote | null;
  /**
   * What one press can answer, the first one first: what the agent recommends, the default where that does something, then
   * the answers that the plan read in the message. Without a reading the words that the ask wants to hear, else "Done", where
   * it names something to do, and then a yes to it. Empty where only words fit.
   */
  presses: Press[];
  /**
   * One press can take its default together with the others, because it can be undone. Not for one that only waits, nor for an
   * ask that only points at an earlier message, which the card does not show.
   */
  safe: boolean;
  sensitive: boolean;
  deadline: Pick<NeedsOperatorItem, 'deadlineAt' | 'deadlinePkt' | 'needed'>;
  answered: StoredAnswer | null;
  /** Latest server revision timestamp for this item (advances on answers and defers), or null if untouched. */
  revision: string | null;
  /** When the person said "Not now" to it, or told the agent to wait, unless something else has happened to it since. */
  heldAt?: string;
  /** The person moved it to another day, in their own words or with "Not now". It is still open, and stands under that day. */
  moved?: Needed;
  /** What the picked plan read of this item, and the name of that reading. */
  reading?: AskItem;
  readingId?: string;
  /** An earlier message of the conversation asks for it, and the newest one does not. */
  askedBefore?: NeedsOperatorItem['askedBefore'];
  /** Hash of the raw stored item when display link cleaning changed its visible text. */
  sourceHash?: string;
}

export interface RowDraft {
  choice: DecisionChoice | null;
  text: string;
  /** With `offered`: which answer was chosen, and what it said then. One that says something else by now goes nowhere. */
  offered?: DecisionSelection['offered'];
  says?: string;
  /** Chosen before a plan had read the ask. */
  quoted?: true;
  /** With `hold`: the day on which the person comes back to it, or null for none. */
  until?: string | null;
  /** The agent's text for somebody, as the person changed it. */
  changed?: string;
  /**
   * Server `answeredAt` observed when this row was first staged or reopened (`null` if unanswered).
   * Preserved across live SSE refreshes and reloads so stale drafts never silently overwrite a
   * newer answer saved in another tab.
   */
  baseAnsweredAt?: string | null;
  /**
   * Proposed default action observed when `'approve'` or `'default'` was staged (`''` when no
   * default existed at staging time). Preserved across live SSE refreshes and reloads so a staged
   * approval never silently adopts a changed or newly added proposal.
   */
  baseDefaultAction?: string;
  /**
   * Question text observed when this item draft was staged or reopened. Preserved across live SSE
   * refreshes, navigation, and reloads so edited, swapped, or shifted items never silently receive
   * a choice written for a different question.
   */
  baseAsk?: string;
  /** Context text observed when this item draft was staged or reopened (`''` if none). */
  baseContext?: string;
  /** Raw source hash observed when this item draft was staged or reopened (stable across display link cleaning). */
  baseSourceHash?: string;
}

export type RowStaleReason = 'revision' | 'default_changed' | 'ask_changed' | 'answers_changed' | null;

export interface DecisionDraft {
  /** The ask this draft was written against. Choices for an older ask are thrown away; everything typed is kept, as the note. */
  askMessageId: string | null;
  rows: Record<string, RowDraft>;
  /** Answered rows the operator opened again to change. */
  reopened: number[];
  /** The composer's text: a free reply, or a note that rides along with the answers. */
  note: string;
  /**
   * The hash of the words that this answers. Only on a card of a paired machine, where the words can
   * change while the ask keeps its ID. Other words then count as a newer ask.
   */
  question?: string;
  /**
   * Set when this note was written for an earlier ask and kept when a newer one arrived: `text`
   * for typed text, `reply` for a reply that may already have reached the agent. `again` is such a
   * reply too, taken back while its ask still stands. The composer
   * says so until the person edits, sends or clears the note. It is never sent by itself.
   */
  askChanged?: AskChangedMark;
  /**
   * The questions that the note was typed for, once its row has lost one of them. It says that it was for something else until they
   * all stand in one row again, or the person changes it.
   */
  typedFor?: number[];
  /**
   * The texts of the other rows of a card whose questions stand under several days, by a question of the row. `note` is the one
   * of the row with the first question. See `draftOfRow`.
   */
  notes?: Record<string, RowNote>;
}

type RowNote = Pick<DecisionDraft, 'note' | 'askChanged' | 'typedFor'>;

const MARKS = ['text', 'reply', 'again'] as const;
export type AskChangedMark = (typeof MARKS)[number];

/**
 * The draft with a new composer note. Any new note drops the `askChanged` mark, since the person
 * has now looked at the text, unless `askChanged` sets it for text put back under a newer ask.
 */
export function withNote(
  current: DecisionDraft,
  note: string,
  askChanged?: AskChangedMark
): DecisionDraft {
  const next: DecisionDraft = { ...current, note };
  if (askChanged && note.trim() !== '') next.askChanged = askChanged;
  else delete next.askChanged;
  delete next.typedFor;
  return next;
}

const isIn = (part: CardPart | undefined, index: number | string): boolean => !part || part.shows.includes(Number(index));
/** A text with what is known of it. */
const rowNote = ({ note, askChanged, typedFor }: RowNote): RowNote => ({ note, ...(askChanged && { askChanged }), ...(typedFor && { typedFor }) });
/** Every text of a draft by a question of its row, the ones of `part` alone. */
const rowNotes = (draft: DecisionDraft, part: CardPart | undefined): [string, RowNote][] =>
  [['0', rowNote(draft)] as [string, RowNote], ...Object.entries(draft.notes ?? {})].filter(([index]) => isIn(part, index));

/** The texts of one row as one. One that was typed on another row says so, unless it was typed for the questions of this one. */
function asOneNote(texts: [string, RowNote][], part: CardPart | undefined): RowNote {
  const written = texts.flatMap(([, one]) => (one.note !== '' ? one : []));
  const isHere = ({ typedFor }: RowNote) => typedFor !== undefined && typedFor.every((index) => isIn(part, index));
  const fromElsewhere = texts.some(([index, one]) => one.note.trim() && Number(index) !== (part?.first ?? 0) && !isHere(one));
  const typedFor = [...new Set(texts.flatMap(([, one]) => (one.note.trim() && one.typedFor) || []))];
  return rowNote({
    note: written.length > 1 ? written.map(({ note }) => note).filter((note) => note.trim()).join('\n\n') : written[0]?.note ?? '',
    askChanged: texts.find(([, one]) => one.askChanged)?.[1].askChanged ?? (fromElsewhere ? 'text' : undefined),
    typedFor: typedFor.length > 0 ? typedFor : undefined,
  });
}

/**
 * What stands in the box of one row of a card: the answers to its questions, and its text. Without a `part` that is all of the
 * draft, its texts as one. A text that was typed on another row, whose questions are dealt with or stand here now, says so.
 */
export function draftOfRow(draft: DecisionDraft, part: CardPart | undefined): DecisionDraft {
  if (!part && !draft.notes) return draft;
  const { note, askChanged: marked, typedFor = [] } = asOneNote(rowNotes(draft, part), part);
  const askChanged = marked ?? (typedFor.some((index) => !isIn(part, index)) ? 'text' : undefined);
  const { notes: _, askChanged: __, typedFor: ___, ...rest } = draft;
  return {
    ...rest,
    rows: Object.fromEntries(Object.entries(draft.rows).filter(([index]) => isIn(part, index))),
    reopened: draft.reopened.filter((index) => isIn(part, index)),
    note,
    ...(askChanged && { askChanged }),
  };
}

/** The draft of the card with that box changed. What stands on its other rows stays. An answer to one of their questions goes there. */
export function withRowDraft(draft: DecisionDraft, part: CardPart | undefined, next: DecisionDraft): DecisionDraft {
  if (!part && !draft.notes) return next;
  const before = draftOfRow(draft, part);
  const kept = before.note === next.note && before.askChanged === next.askChanged;
  const texts = Object.fromEntries(rowNotes(draft, undefined).filter(([index]) => kept || !isIn(part, index)));
  if (!kept) texts[part?.first ?? 0] = rowNote(next);
  const { 0: first, ...others } = texts;
  const notes = Object.fromEntries(Object.entries(others).filter(([, one]) => one.note !== '' || one.askChanged));
  const { note: _, askChanged: __, typedFor: ___, ...rest } = next;
  return {
    ...rest,
    rows: { ...Object.fromEntries(Object.entries(draft.rows).filter(([index]) => !isIn(part, index))), ...next.rows },
    reopened: [...draft.reopened.filter((index) => !isIn(part, index) && !next.reopened.includes(index)), ...next.reopened],
    ...(first ?? { note: '' }),
    ...(Object.keys(notes).length > 0 && { notes }),
  };
}

/**
 * The draft once a row has other questions than before. The text goes with the row that the person looks at. Where that one lacks a
 * question that the text was typed on, it says that it was written for something else.
 */
export function withNoteAlong(draft: DecisionDraft, before: CardPart | undefined, now: CardPart | undefined): DecisionDraft {
  const home = String(now?.first ?? 0);
  const texts = rowNotes(draft, before);
  const isLost = lacksSome(before, now) && texts.some(([, { note }]) => note.trim());
  if (!isLost && !texts.some(([index, { note }]) => index !== home && note !== '')) return draft;
  const mine = asOneNote(texts, before);
  const away: DecisionDraft = { ...draft, notes: Object.fromEntries(rowNotes(draft, undefined).filter(([index]) => index !== '0' && !isIn(before, index))) };
  if (isIn(before, 0)) {
    away.note = '';
    delete away.askChanged;
    delete away.typedFor;
  }
  const there = asOneNote(rowNotes(away, now), now);
  const typedFor = [...new Set([...mine.typedFor ?? [], ...there.typedFor ?? [], ...(isLost ? before!.shows : [])])];
  const carried = withNote(draftOfRow(away, now), [mine.note, there.note].filter((note) => note.trim()).join('\n\n'), mine.askChanged ?? there.askChanged);
  return withRowDraft(away, now, { ...carried, ...(typedFor.length > 0 && { typedFor }) });
}

/** The draft once the person changes an answer in it: a message taken back is no longer the one that may have arrived. */
export function withoutAgain(draft: DecisionDraft): DecisionDraft {
  if (draft.askChanged !== 'again') return draft;
  const { askChanged: _, ...rest } = draft;
  return rest;
}

/** What the person wrote for an item: an answer in their own words, when no other choice took its place, and a text of the agent as they changed it. */
const written = ({ choice, text, changed }: RowDraft): string[] =>
  [choice === 'override' || choice === null ? text : '', changed ?? ''].filter((words) => words.trim() !== '');

/** The number that each question of a card shows, or null where it shows none. */
type Numbers = readonly (number | null)[];
/** Everything typed for a card, piece by piece: what was written for each item, with its number when there are several, and then the note. */
const typedPieces = ({ rows, note, notes = {} }: Pick<DecisionDraft, 'rows' | 'note' | 'notes'>, numbers: Numbers): string[] => [
  ...Object.entries(rows).flatMap(([index, row]) => {
    const number = numbers[Number(index)];
    return written(row).map((words) => (numbers.length > 1 && number !== null ? `${number ?? Number(index) + 1}. ${words}` : words));
  }),
  note,
  ...Object.values(notes).map((one) => one.note),
].filter(Boolean);
/** The same as one text. */
const typedText = (...typed: Parameters<typeof typedPieces>): string => typedPieces(...typed).join('\n');

export const EMPTY_ROW: RowDraft = { choice: null, text: '' };

/** Whether anything is chosen or typed for an item. */
export const holdsWork = (row: RowDraft | undefined): boolean =>
  Boolean(row && (row.choice !== null || row.text.trim() !== '' || row.changed !== undefined));

/** Whether all there is of an item is a text for somebody, as the person changed it. Nothing is chosen for that yet. */
const holdsOnlyAText = ({ changed, choice, text }: RowDraft = EMPTY_ROW): boolean => changed !== undefined && choice === null && text.trim() === '';

/** What a notice calls one question among several: by its number, or by its first words when the agent gave it none. */
function rowName({ number, numbered, ask }: Pick<RowModel, 'number' | 'numbered' | 'ask'>): string {
  if (numbered) return `Question ${number}`;
  return `“${ask.length > 48 ? `${ask.slice(0, 47).replace(/\s+\S*$/, '')}…` : ask}”`;
}

export function emptyDraft(askMessageId: string | null): DecisionDraft {
  return { askMessageId, rows: {}, reopened: [], note: '' };
}

/**
 * Answers the server already holds for this card. They count only for the ask they were given
 * to: once the agent asks again, the stored set belongs to an older message and is ignored.
 */
export function readAnswered(card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>): Record<number, StoredAnswer> {
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return {};
  const state = raw as { askMessageId?: unknown; items?: unknown };
  if (!state.items || typeof state.items !== 'object') return {};
  const storedAsk = typeof state.askMessageId === 'string' ? state.askMessageId : null;
  if (storedAsk !== (card.askMessageId ?? null)) return {};

  const out: Record<number, StoredAnswer> = {};
  const entries = state.items as Record<string, Partial<StoredAnswer> | undefined>;
  for (let i = 0; i < card.items.length; i++) {
    const entry = entries[String(i)];
    if (!entry || typeof entry !== 'object' || typeof entry.choice !== 'string') continue;
    out[i] = {
      choice: entry.choice as DecisionChoice,
      text: typeof entry.text === 'string' ? entry.text : '',
      answeredAt: typeof entry.answeredAt === 'string' ? entry.answeredAt : '',
      ...(entry.by === 'words' && { by: 'words' as const }),
      ...(entry.whose === 'agent' && { whose: 'agent' as const }),
      ...(entry.closed && { closed: true }),
      ...(entry.onItsWay && { onItsWay: entry.onItsWay }),
    };
  }
  return out;
}

/**
 * Per-item revision timestamps recorded by the server for this ask (advances on both answers and
 * defers so a deferred item still carries a newer revision even after `items[i]` is cleared).
 * `held` has those of a defer alone.
 */
export function readRevisions(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>,
  of: 'revisions' | 'held' = 'revisions'
): Record<number, string> {
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return {};
  const state = raw as { askMessageId?: unknown; revisions?: unknown; held?: unknown };
  if (!state[of] || typeof state[of] !== 'object') return {};
  const storedAsk = typeof state.askMessageId === 'string' ? state.askMessageId : null;
  if (storedAsk !== (card.askMessageId ?? null)) return {};

  const out: Record<number, string> = {};
  const entries = state[of] as Record<string, unknown>;
  for (let i = 0; i < card.items.length; i++) {
    const rev = entries[String(i)];
    if (typeof rev === 'string' && rev.trim()) {
      out[i] = rev;
    }
  }
  return out;
}

/** Effective server revision for a row (`revisions[i] ?? answered?.answeredAt ?? null`). */
export function rowRevision(
  row: Pick<RowModel, 'answered'> & { revision?: string | null }
): string | null {
  return row.revision !== undefined ? row.revision : (row.answered?.answeredAt ?? null);
}

/** Whether words settled it that somebody wrote. What the person chooses or types for it here counts more, so the two are no conflict. */
export const settledByWords = (row: Pick<RowModel, 'answered'>): boolean => row.answered?.by === 'words';

/** Whether the agent settled it, with something it wrote later. The person has not answered it then. */
export const settledByAgent = (row: Pick<RowModel, 'answered'>): boolean => settledByWords(row) && row.answered?.whose === 'agent';

/** What an answer says about the default of its row. */
type RowDefault = Partial<Pick<RowModel, 'hasDefault' | 'defaultAction' | 'own' | 'sensitive'>>;

/** The default that a choice takes, as the agent wrote it, or `''`. A plain yes to the ask takes none that names no step. */
export function rowDefaultAction(row: RowDefault, choice: DecisionChoice | null = 'default'): string {
  if (row.hasDefault) return row.defaultAction ?? '';
  return choice === 'default' || (choice === 'approve' && isOwnPlan(row)) ? (row.own?.text ?? '') : '';
}

/** Normalized question text for a row, used to pin staged drafts to the exact question viewed. */
export function rowAskText(row: Partial<Pick<RowModel, 'ask'>>): string {
  return (row.ask ?? '').trim();
}

/** Normalized context text for a row, used to pin staged drafts to the exact context viewed. */
export function rowContextText(row: Partial<Pick<RowModel, 'context'>>): string {
  return (row.context ?? '').trim();
}

/** The words of an answer as far as they count: `"Yes."` and `yes` are the same. */
const bare = (words: string): string => words.toLowerCase().replace(/["'\u2018-\u201f\u00ab\u00bb]/g, '').replace(/\s+/g, ' ').replace(/[\s.,;:!]+$/, '').trim();

/** What an answer says without "as you recommend", which a default of the same words does not have. */
const plainly = (says: string): string => bare(says === PLAIN_ANSWERS.yesAsRecommended ? PLAIN_ANSWERS.yes : says === PLAIN_ANSWERS.noAsRecommended ? PLAIN_ANSWERS.no : says);

/** Whether "Not now" stands on a question. Nothing waits for an offer, so there is nothing to put off. */
const putsOff = (reading: AskItem | undefined): boolean => reading?.kind !== 'offer';
/** Whether an answer of the agent is what that button does. */
const saysNotNow = ({ says }: AskItem['answers'][number]): boolean => bare(says) === 'not now';

/** What the agent recommends comes first. */
const bestFirst = (presses: Press[]): Press[] => [...presses].sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));

/** The answers that the plan read in the message, the default first. One that says the same as the default or as "Not now" has no button of its own. */
function readPresses(reading: AskItem): Press[] {
  const { answers, brings, missing } = reading;
  const byDefault = reading.default?.waits ? null : reading.default;
  const press = (offered: Press['offered'], label: string, sent?: true): Press => {
    const { says, effect, confirm } = offeredPress(reading, offered)!;
    return {
      choice: 'offered', offered, label, says,
      // The rules can know of one that the plan calls harmless. Then nobody can say which of the two it is.
      ...(confirm && { once: effect === 'outside' || effect === 'final' ? effect : 'unsure' }),
      ...(sent && { sent }),
    };
  };
  const again = ({ asDefault, says, confirm }: AskItem['answers'][number]) =>
    byDefault !== null && confirm === byDefault.confirm && (asDefault === true || plainly(says) === bare(byDefault.does));
  const best = { recommended: true as const };
  return bestFirst([
    ...(byDefault ? [{ ...press('default', APPROVE_DEFAULT), ...((byDefault.recommended || answers.some((one) => one.recommended && again(one))) && best) }] : []),
    ...answers.flatMap((answer, place) => (again(answer) || (putsOff(reading) && saysNotNow(answer)) ? []
      : [{ ...press(place, asLabel(answer.label), brings.some(({ what }) => what === 'message') ? answer.sent : undefined), ...(answer.recommended && best) }])),
    ...(missing ? [press('missing', `Ask for the ${BROUGHT_NAMES[missing.what]}`)] : []),
  ]);
}

/** The words that the ask wants to hear, where no plan has read it. */
const wordPresses = ({ words = [] }: NeedsOperatorItem): Press[] =>
  words.map(({ label, says, confirm, recommended }, offered) => ({ choice: 'offered', offered, label, says, quoted: true, ...(confirm && { once: 'unsure' as const }), ...(recommended && { recommended }) }));

function describeItem(
  card: Pick<InboxCard, 'kind' | 'items' | 'metadata' | 'askReading'>,
  item: NeedsOperatorItem,
  index: number,
  answered: StoredAnswer | null,
  revision: string | null
): RowModel {
  const { reading } = item;
  const own = reading ? null : ownDefault(item);
  const defaultAction = item.hasDefault && !own?.rests ? proposedDefaultAction(item.defaultAction) : '';
  const hasDefault = Boolean(defaultAction);
  const reversible = hasDefault && item.reversible;
  // A card is an access when a sign-in is named anywhere in it, which says nothing of a question that a plan has read.
  const humanAction = card.kind === 'outbound_draft' || (card.kind === 'auth_grant' && !reading);
  const sensitive = Boolean(item.sensitive) || (humanAction && !card.items.some((row) => row.sensitive));
  const pointsBack = isImplicitReferenceApproval(item.ask);
  // An invitation to object describes the agent's step. Only the person can say how to proceed.
  const objection = !hasDefault && !reading && item.ask.split(/(?<=[.!?;])\s+/).some((sentence) =>
    OBJECTION.test(sentence.replace(/[*_~()[\]]/g, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase()));
  const yesNo = !objection && !sensitive && !requiresExplicitAnswer(item.ask) && !pointsBack;
  const canDo = !objection && !pointsBack && !isPlainQuestion(item.ask) && (!sensitive || !stepAsksForWords(item.ask));
  const wantsWords = !yesNo && !canDo;
  const undoable = reversible && !item.onceMore && !sensitive && !humanAction && !card.metadata?.t3RuntimeRequest && !pointsBack;
  const moved = item.needed?.saidBy === 'person' ? item.needed : null;
  const row: RowModel = {
    index,
    number: shownNumber(item, index) ?? index + 1,
    numbered: shownNumber(item, index) !== null,
    ...(item.sharesNumber && { sharesNumber: item.sharesNumber }),
    ...(item.after !== undefined && { after: item.after }),
    ask: item.ask,
    context: item.context?.trim() ? item.context.trim() : null,
    ...(item.beside?.trim() && { beside: item.beside.trim() }),
    defaultAction,
    hasDefault,
    reversible,
    requiresAnswer: !hasDefault && wantsWords,
    proposal: !hasDefault ? 'none' : undoable ? 'will' : 'needs_approval',
    own,
    note: hasDefault || own ? null : readDefaultNote(item.defaultNote),
    presses: reading ? readPresses(reading) : [],
    safe: (reading ? reading.default !== null && !reading.default.waits && !reading.default.confirm : undoable) && !moved,
    sensitive,
    deadline: { deadlineAt: item.deadlineAt ?? null, deadlinePkt: item.deadlinePkt ?? null, needed: item.needed ?? null },
    answered,
    revision,
    ...(moved && { moved }),
    ...(reading && { reading, readingId: card.askReading?.id }),
    ...(item.askedBefore && { askedBefore: item.askedBefore }),
    ...(item.sourceHash && { sourceHash: item.sourceHash }),
  };
  const withSame = (): RowModel => {
    const byDefault = approvesDefault(row) ?? (onlyWaits(row) ? 'waits' : undefined);
    // Where a hidden link was left out of the words, or an older reading did not say what it cut them from, nobody can say.
    const source = item.sourceHash ? undefined : reading ? reading.default?.source : JSON.stringify([item.defaultAction, item.defaultNote]);
    if (!byDefault || !source || moved) return row;
    const { needed, deadlineAt } = row.deadline;
    return { ...row, sameDefault: JSON.stringify([source, proposalLine(row), byDefault, sensitive, deadlineAt, needed?.day, needed?.at]) };
  };
  if (reading) return withSame();
  const press = (choice: 'default' | 'approve' | 'done', unsure: boolean, unread = false) => {
    const says = choiceWords(row, { choice, awaitOperator: choice === 'approve' && sensitive });
    row.presses.push({ choice, label: choiceLabel(choice, row), says, ...(unsure ? { once: 'unsure' as const } : unread && { unread }) });
  };
  const words = wordPresses(item);
  // Nobody can tell what an earlier message holds that the ask only points at.
  const unsure = !sensitive && (pointsBack || (item.onceMore ?? (hasDefault && !reversible)));
  if (own?.rests) row.presses.push(...words);
  else {
    if (own && !isOwnPlan(row)) press('default', true);
    else if (hasDefault || own) press(undoable ? 'default' : 'approve', !undoable && unsure);
    const [byDefault] = row.presses;
    const isSame = ({ says }: Press) => byDefault !== undefined && plainly(says) === bare(defaultAction.replace(RECOMMENDED, ' '));
    if (byDefault && (RECOMMENDED.test(defaultAction) || words.some((one) => one.recommended && isSame(one)))) byDefault.recommended = true;
    row.presses.push(...words.filter((one) => !isSame(one)));
  }
  // Whatever names something to do has "Done". Where a yes would fit too, nobody knows whose step it is, and the agent may
  // take it for that yes, so there it is chosen first as well.
  // The agent named the words that it wants to hear, so neither stands beside those.
  if (canDo && !words.length) press('done', Boolean(item.confirmDone), yesNo);
  if (yesNo && !hasDefault && !words.length) press('approve', unsure, true);
  row.presses = bestFirst(row.presses);
  return withSame();
}

/** One model per item of the card: what it asks, what the agent proposes, what can be chosen. */
export function buildRowModels(card: Pick<InboxCard, 'kind' | 'askMessageId' | 'items' | 'metadata' | 'askReading'>): RowModel[] {
  const answered = readAnswered(card);
  const revisions = readRevisions(card);
  const held = readRevisions(card, 'held');
  return card.items.map((item, index) => {
    const ans = answered[index] ?? null;
    const revision = revisions[index] ?? ans?.answeredAt ?? null;
    const row = describeItem(card, item, index, ans, revision);
    return !ans && revision && held[index] === revision ? { ...row, heldAt: revision } : row;
  });
}

/** The rows as their questions stand in the message. By their index, those that only the plan found are behind all others. */
export const inOrder = <Row extends Pick<RowModel, 'index' | 'after'>>(rows: readonly Row[]): Row[] =>
  [...rows].sort((a, b) => (a.after ?? a.index) - (b.after ?? b.index) || Number(a.after !== undefined) - Number(b.after !== undefined) || a.index - b.index);

/** The choices a row offers, in display order. Only what the server will accept. */
export const choicesFor = ({ presses, reading }: Pick<RowModel, 'presses' | 'reading'>): DecisionChoice[] =>
  [...presses.map(({ choice }) => choice), 'override', ...(putsOff(reading) ? ['hold' as const] : [])];

/** Not now. The person comes back to it on this day, such as "2026-12-29", or says none. */
export interface NotNow {
  choice: 'hold';
  until: string | null;
}

/** All that a row can be answered with: a press, words of one's own, or not now. */
export type Answer = Press | NotNow | 'override';

export const isNotNow = (answer: Answer): answer is NotNow => answer !== 'override' && answer.choice === 'hold';

/** Names an answer among those of its row. */
export const answerKey = (answer: Answer): string =>
  answer === 'override' ? answer : isNotNow(answer) || answer.offered === undefined ? answer.choice : `${answer.choice}:${answer.offered}`;

/** Whether one press can send it, where the question is the only one. Everything else is chosen first, and sent with a second press. */
export const goesAtOnce = (answer: Answer): boolean => answer !== 'override' && (isNotNow(answer) || (!answer.once && !answer.unread));

const RECOMMENDED_SAYS: readonly string[] = [PLAIN_ANSWERS.yesAsRecommended, PLAIN_ANSWERS.noAsRecommended];
/**
 * Whether the words on its button leave out some of what the agent gets. Then those stand below it. "Done" says all there is,
 * unless the agent asked for a word of its own, and so does "Yes" with "Recommended" behind it.
 */
export const saysMore = ({ choice, label, says, offered, sent, recommended }: Press): boolean =>
  choice === 'done' ? says.includes('"') : typeof offered === 'number' && !sent && bare(label) !== bare(says) && !(recommended && RECOMMENDED_SAYS.includes(says));

/** The press that takes the default of a row. */
export const defaultPress = ({ presses }: Pick<RowModel, 'presses'>): Press | undefined =>
  presses.find(({ choice, offered }) => choice === 'default' || offered === 'default');

/** The same, also where only the person can say that it is fine. */
export const approvesDefault = (row: Pick<RowModel, 'presses'>): Press | undefined =>
  defaultPress(row) ?? row.presses.find(({ label }) => label === APPROVE_DEFAULT);

/** Whether a default only waits. It has a line then, and no button. */
export const onlyWaits = ({ reading, own }: Pick<RowModel, 'reading' | 'own'>): boolean => Boolean(reading ? reading.default?.waits : own?.rests);

/** The press that a draft chose, as long as the row still has it and it still says the same. A reading can have a word of before in another place. */
export const chosenPress = ({ presses }: Partial<Pick<RowModel, 'presses'>>, entry: RowDraft | undefined): Press | undefined =>
  entry?.quoted ? presses?.find(({ offered, says }) => typeof offered === 'number' && bare(says) === bare(entry.says ?? ''))
    : presses?.find(({ choice, offered, says }) => choice === entry?.choice && offered === entry.offered && (choice !== 'offered' || says === entry.says));

/**
 * Whether a word that was chosen before the plan had read the ask is an answer of that reading too, to the same words of the agent.
 * The plan words the question anew then, and the press stays.
 */
const isReadSince = (row: Partial<Pick<RowModel, 'presses' | 'reading'>>, entry: RowDraft | undefined): boolean => {
  const [quote, asked] = [row.reading?.quote ?? '', entry?.baseAsk ?? ''].map((words) => bare(plainWords(words)));
  return entry?.quoted === true && quote !== '' && asked !== '' && chosenPress(row, entry) !== undefined && (quote.includes(asked) || asked.includes(quote));
};

/** The same choice as an answer to the question as the reading has it, so that a later choice is one to that too. */
export function asReadSince<Entry extends RowDraft | undefined>(row: RowModel | undefined, entry: Entry): Entry | RowDraft {
  if (!row || !entry || !isReadSince(row, entry)) return entry;
  const { quoted: _, baseSourceHash: __, ...kept } = entry;
  return { ...kept, ...chosenAs(chosenPress(row, entry)!), baseAsk: rowAskText(row), baseContext: rowContextText(row), ...(row.sourceHash && { baseSourceHash: row.sourceHash }) };
}

/** Whether a chosen answer is no longer there, because the agent or the plan offers others by now. */
const isPressGone = (row: Partial<Pick<RowModel, 'presses'>>, entry: RowDraft | undefined): boolean =>
  Boolean(row.presses && entry?.choice && entry.choice !== 'override' && entry.choice !== 'hold' && !chosenPress(row, entry));

/** What a draft keeps of a chosen answer. */
export const chosenAs = (answer: Press | NotNow): Pick<RowDraft, 'choice' | 'offered' | 'says' | 'quoted' | 'until'> => {
  if (isNotNow(answer)) return { choice: 'hold', until: answer.until };
  const { choice, offered, says, quoted } = answer;
  return choice === 'offered' ? { choice, offered, says, ...(quoted && { quoted }) } : { choice };
};

/** The day of a "Not now", as far as a draft or a message has one. */
const untilOf = ({ choice, until }: Pick<RowDraft, 'choice' | 'until'>): Pick<RowDraft, 'until'> =>
  choice === 'hold' && until !== undefined ? { until } : {};

/** A step of the person whose default does something later by itself. Agreeing with it leaves the step open, as with every plan for one. */
const isOwnPlan = ({ own, sensitive }: RowDefault): boolean => Boolean(sensitive && own && !own.rests);

/** Every default is approved by the same words. */
const APPROVE_DEFAULT = 'Approve default';

/** What a choice is called on its row. An answer that was read has the agent's own words, on its press. */
export function choiceLabel(
  choice: DecisionChoice,
  row: Pick<RowModel, 'hasDefault' | 'own' | 'sensitive' | 'requiresAnswer' | 'presses' | 'reading'>
): string {
  if (choice === 'default' || (choice === 'approve' && (row.hasDefault || isOwnPlan(row)))) return APPROVE_DEFAULT;
  // Beside "Approve default" a bare "Approve" could be read as the same thing.
  if (choice === 'approve') return row.own && !row.own.rests ? 'Go ahead' : 'Approve';
  if (choice === 'override') {
    const { reading } = row;
    // With an answer to choose, one's own words are something else than that.
    const other = !reading ? row.hasDefault || (row.own && !row.own.rests && !row.requiresAnswer) || row.presses.some(({ choice: one }) => one === 'offered')
      : reading.open ? reading.default !== null && !reading.default.waits
        : row.presses.some(({ offered }) => offered !== 'missing');
    return other ? 'Something else' : 'Answer';
  }
  return { done: 'Done', hold: 'Not now', offered: 'Answer' }[choice];
}

/** What the person told the agent, on the line of an answered item. */
export function answerWords({ choice, text, whose, closed }: Pick<StoredAnswer, 'choice' | 'text' | 'whose' | 'closed'>, reading?: AskItem): string {
  if (closed) return 'You closed it without an answer';
  if (whose === 'agent') return `The agent wrote: ${plainWords(text)}`;
  if (choice === 'offered' && text && text === reading?.default?.says) return 'You approved the default';
  if (choice === 'override' || choice === 'offered') return text ? `You said: ${plainWords(text)}` : 'You answered';
  return { default: 'You approved the default', approve: 'You approved', done: 'You did it', hold: 'You said not now' }[choice];
}

/** A default that only answers the question. "Agent will: yes" says nothing. */
const ONLY_ANSWERS = /^(?:yes|yep|no|nope|ok(?:ay)?|sure|both|neither|either|option|variant|version|choice)\b|^[\d\s.,:%$€£]+$/i;

const UNTIL = 'Until you answer';

/** The line under an ask that says what the agent does next: a lead, and its own words after it. */
export function proposalLine(row: RowModel): { lead: string; text: string | null } {
  if (onlyWaits(row)) return { lead: `${UNTIL}:`, text: row.reading?.default?.does ?? row.own!.text };
  if (row.reading) {
    const { kind, default: byDefault } = row.reading;
    if (byDefault) return { lead: 'Default:', text: byDefault.does };
    return { lead: kind === 'offer' ? 'An offer of the agent. Nothing waits for it.' : 'Nothing happens until you answer.', text: null };
  }
  if (row.own) return { lead: 'Default:', text: row.own.text };
  if (row.proposal === 'none') {
    const waits = row.sensitive ? 'The agent waits for you' : 'The agent waits for your answer';
    if (!row.note) return { lead: `${waits}.`, text: null };
    if (!row.note.waits) return { lead: 'If you do not answer:', text: row.note.text };
    const reason = row.note.text;
    // A reason that is a sentence of its own starts with a capital.
    return {
      lead: `${waits}${/^\p{Lu}/u.test(reason) ? '.' : ':'}`,
      text: /[!?]$/.test(reason) ? reason : `${reason}.`,
    };
  }
  const answers = ONLY_ANSWERS.test(row.defaultAction);
  const lead = row.sensitive
    ? 'Proposed step:'
    : row.proposal === 'will'
      ? answers ? 'The default is:' : 'Agent will:'
      : answers ? 'Once you approve:' : 'Agent will, once you approve:';
  return { lead, text: row.defaultAction };
}

/** When the row is due, worded as in the list and in the viewer's own time. */
export function rowDue(row: Pick<RowModel, 'deadline'>, nowMs = Date.now(), timeZone?: string): DueChipInfo | null {
  const when = whenItemNeeded(row.deadline, nowMs, timeZone);
  if (!when) return null;
  const due = formatWhenChip(when, nowMs, timeZone);
  return due.ms === null ? null : due;
}

/** The same moment as the agent wrote it, "18:30 in Istanbul", when that clock shows another time than the viewer's. */
export function agentsTime({ deadline: { deadlineAt, deadlinePkt, needed } }: Pick<RowModel, 'deadline'>): string | null {
  // Another moment counts by now, and those words name the old one.
  if (needed && Date.parse(needed.at ?? '') !== Date.parse(deadlineAt ?? '')) return null;
  // Dusk writes a day and a clock itself where it cannot use the words of the agent.
  if (/^\d{4}-\d{2}-\d{2}\b/.test(deadlinePkt ?? '')) return null;
  const clock = deadlinePkt?.match(/\b(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\b)?|\b(\d{1,2})\s*([ap])\.?m\b/i);
  if (!clock || !deadlineAt) return null;
  const half = (clock[3] ?? clock[5])?.toLowerCase();
  const said = Number(clock[1] ?? clock[4]);
  const hour = half ? (said % 12) + (half === 'p' ? 12 : 0) : said;
  if (localClock(deadlineAt) === `${String(hour).padStart(2, '0')}:${clock[2] ?? '00'}`) return null;
  return deadlinePkt!.replace(/^today\s+/i, '').replace(/(\d(?:\s*[aApP]\.?[mM]\.?)?)\s+(\p{Lu}\p{Ll}[\p{L} ]*?)(?:\s+time)?$/u, '$1 in $2');
}

/** "Tue 29 Dec", or "Tue 29 Dec, 09:30" where they named a time. A day alone is a date on a calendar, the same in every zone. */
export function dayWords({ day, at }: Pick<Needed, 'day' | 'at'>): string {
  const when = new Date(at ?? day);
  if (Number.isNaN(when.getTime())) return day;
  const say = (part: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...part, ...(!at && { timeZone: 'UTC' }) }).format(when);
  const date = `${say({ weekday: 'short' })} ${say({ day: 'numeric', month: 'short' })}`;
  return at ? `${date}, ${say({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}` : date;
}

/**
 * True when a staged `'approve'` or `'default'` choice was recorded against a different proposed
 * default (or is a legacy stored draft lacking `baseDefaultAction` while a concrete default now
 * exists), so Send never silently adopts a changed or newly added proposal.
 */
export function isRowDefaultStale(
  row: RowDefault & Partial<Pick<RowModel, 'sourceHash'>>,
  entry: RowDraft | undefined
): boolean {
  if (!entry || (entry.choice !== 'approve' && entry.choice !== 'default')) return false;
  if (row.sourceHash && entry.baseSourceHash && entry.baseSourceHash === row.sourceHash) return false;
  const currentDefault = rowDefaultAction(row, entry.choice);
  if (entry.baseDefaultAction !== undefined) {
    return entry.baseDefaultAction !== currentDefault;
  }
  // Legacy stored drafts created before `baseDefaultAction` existed have unknown proposal
  // provenance; treat them conservatively as stale whenever a default is present.
  return Boolean(currentDefault);
}

/**
 * True when a staged or reopened draft row was recorded against a different question text
 * (or came from legacy storage lacking `baseAsk`), so edited, swapped, or shifted items
 * never silently receive an answer written for another question.
 */
export function isRowAskStale(
  row: Partial<Pick<RowModel, 'ask' | 'context' | 'sourceHash' | 'presses' | 'reading'>>,
  entry: RowDraft | undefined,
  isReopened = false
): boolean {
  if ((!isReopened && !holdsWork(entry)) || isReadSince(row, entry)) return false;
  const currentAsk = rowAskText(row);
  if (!currentAsk) return false;
  if (row.sourceHash && entry?.baseSourceHash) {
    return entry.baseSourceHash !== row.sourceHash;
  }
  if (entry?.baseAsk === undefined) return true;
  if (entry.baseAsk.trim() !== currentAsk) return true;
  const currentContext = rowContextText(row);
  if (entry.baseContext !== undefined) {
    return entry.baseContext.trim() !== currentContext;
  }
  return false;
}

/**
 * Classifies why a staged or reopened draft row is stale, or `null` when it is still current:
 * - `'revision'`: server answer/deferral revision changed since staging/reopening (or legacy draft).
 * - `'default_changed'`: proposed default changed since `'approve'`/`'default'` was staged.
 * - `'ask_changed'`: question text changed or shifted since staging/reopening (or legacy draft lacking `baseAsk`).
 * - `'answers_changed'`: the question no longer has the answer that was chosen, in the words it had then.
 */
export function rowDraftStaleReason(
  row: Pick<RowModel, 'answered'> &
    RowDefault & Partial<Pick<RowModel, 'ask' | 'context' | 'presses' | 'sourceHash'>> & { revision?: string | null },
  entry: RowDraft | undefined,
  isReopened: boolean
): RowStaleReason {
  if (!isReopened && !holdsWork(entry)) return null;
  // Their own answer is on its way, and the text stays with the question.
  if (row.answered?.onItsWay && holdsOnlyAText(entry)) return null;
  const currentRevision = rowRevision(row);
  // Legacy drafts (saved before `baseAnsweredAt` existed) have unknown provenance (`null`),
  // so any server answer or revision triggers a conflict instead of silently adopting it.
  const baseRevision = entry?.baseAnsweredAt !== undefined ? entry.baseAnsweredAt : null;
  if (currentRevision !== baseRevision && !settledByWords(row)) return 'revision';
  if (isRowDefaultStale(row, entry)) return 'default_changed';
  if (isRowAskStale(row, entry, isReopened)) return 'ask_changed';
  return isPressGone(row, entry) ? 'answers_changed' : null;
}

/**
 * True when a staged or reopened draft row was opened against an earlier server revision
 * (or legacy unknown revision when `baseAnsweredAt` is missing), or when the row's question
 * or proposed default changed since staging.
 */
export function isRowDraftStale(
  row: Pick<RowModel, 'answered'> &
    RowDefault & Partial<Pick<RowModel, 'ask' | 'context' | 'presses' | 'sourceHash'>> & { revision?: string | null },
  entry: RowDraft | undefined,
  isReopened: boolean
): boolean {
  return rowDraftStaleReason(row, entry, isReopened) !== null;
}

/** A row still needs the operator: not answered yet, opened again, or holding an edit that is stale or newer than their words. */
export function isPending(row: RowModel, draft: DecisionDraft): boolean {
  const reopened = draft.reopened.includes(row.index);
  const entry = draft.rows[String(row.index)];
  return (
    row.answered === null ||
    reopened ||
    (settledByWords(row) && holdsWork(entry)) ||
    isRowDraftStale(row, entry, reopened)
  );
}

/**
 * The draft once later words of the person, or Undo, have opened items again that their words had settled. What was chosen or
 * typed for such an item stands as it is, and one that was only opened by hand is open by itself now.
 */
export function openedByWords(draft: DecisionDraft, before: RowModel[], now: RowModel[]): DecisionDraft {
  const opened = now.filter(({ index, ask, answered }) =>
    answered === null && before.some((row) => row.index === index && row.ask === ask && settledByWords(row)) &&
    (draft.rows[index] || draft.reopened.includes(index)));
  if (opened.length === 0) return draft;
  const rows = { ...draft.rows };
  for (const row of opened) {
    const entry = rows[row.index];
    if (entry && holdsWork(entry)) rows[row.index] = { ...entry, baseAnsweredAt: rowRevision(row) };
    else delete rows[row.index];
  }
  return { ...draft, rows, reopened: draft.reopened.filter((index) => !opened.some((row) => row.index === index)) };
}

/**
 * The draft where a text for somebody goes along with its open question, as the person changed it. A "Not now" to that, here or in
 * another window, is no reason to look at the text again.
 */
export function withOpenTexts(draft: DecisionDraft, rows: RowModel[]): DecisionDraft {
  const behind = rows.filter((row) => {
    const entry = draft.rows[row.index];
    return holdsOnlyAText(entry) && row.answered === null && (entry.baseAnsweredAt ?? null) !== rowRevision(row);
  });
  if (behind.length === 0) return draft;
  return { ...draft, rows: { ...draft.rows, ...Object.fromEntries(behind.map((row) => [row.index, { ...draft.rows[row.index], baseAnsweredAt: rowRevision(row) }])) } };
}

export function pendingRows(rows: RowModel[], draft: DecisionDraft): RowModel[] {
  return rows.filter((row) => isPending(row, draft));
}

/** The questions that count as open: those of the newest message, and what an earlier one asked for only once nothing else is left. */
export function askedNow<Row extends Pick<RowModel, 'askedBefore'>>(pending: Row[]): Row[] {
  const newest = pending.filter(({ askedBefore }) => !askedBefore);
  return newest.length > 0 ? newest : pending;
}

/**
 * What stands in the reply box for the open questions of a card with several: a line that begins with the number of one is for
 * that one, as the server takes it. Where two questions have the same number, it says too little.
 */
export function linesFor(rows: RowModel[], draft: DecisionDraft): ReadonlyMap<number, string> {
  const lines = new Map<number, string>();
  const shown = rows.map((row) => row.numbered ? row.number : null);
  for (const line of draft.note.split('\n')) {
    const answer = numberedAnswer(line, shown, 'note');
    if (answer && isPending(rows[answer.index], draft)) lines.set(rows[answer.index].index, answer.words);
  }
  return lines;
}

/** The draft where a button lets go of each question that has a line in the reply box. Without the line it stays that way. */
export function withLinesFirst(rows: RowModel[], draft: DecisionDraft): DecisionDraft {
  const chosen = [...linesFor(rows, draft).keys()].filter((index) => draft.rows[index]?.choice);
  if (chosen.length === 0) return draft;
  const next = { ...draft.rows };
  for (const index of chosen) {
    const { offered: _, says: __, until: ___, ...rest } = next[index];
    if (holdsWork({ ...rest, choice: null })) next[index] = { ...rest, choice: null };
    else delete next[index];
  }
  return { ...draft, rows: next };
}

/** Pending rows whose default is safe to accept in one click. */
export function safeDefaultRows(rows: RowModel[], draft: DecisionDraft): RowModel[] {
  return pendingRows(rows, draft).filter((row) => row.safe);
}

/** Every pending row is a safe default: the card can be answered in one action. */
export function canTakeAllDefaults(rows: RowModel[], draft: DecisionDraft): boolean {
  const pending = pendingRows(rows, draft);
  return pending.length > 0 && pending.every((row) => row.safe);
}

/**
 * Resolves a stale per-row conflict when the operator clicks "Review latest":
 * - When another tab saved a confirmed answer (`row.answered !== null`), drops the stale draft
 *   for that row and collapses it back to the confirmed answer.
 * - When the staged proposal, the question or the chosen answer changed, clears the stale choice
 *   (and drops the row if nothing was typed) so the operator consciously chooses again.
 * - When another tab deferred the item (`row.answered === null`) without changing the proposal,
 *   clears the reopened/stale flag and syncs `baseAnsweredAt` to `row.revision` so Send re-enables.
 */
export function applyReviewLatestToDraft(
  row: Pick<RowModel, 'index' | 'answered'> &
    RowDefault & Partial<Pick<RowModel, 'ask' | 'context' | 'presses' | 'sourceHash'>> & { revision?: string | null },
  draft: DecisionDraft
): DecisionDraft {
  const index = row.index;
  const wasReopened = draft.reopened.includes(index);
  const nextReopened = draft.reopened.filter((n) => n !== index);
  const existing = draft.rows[String(index)];
  const chooseAgain = isRowDefaultStale(row, existing) || isRowAskStale(row, existing, wasReopened) || isPressGone(row, existing);
  const currentAsk = rowAskText(row);
  if (
    row.answered !== null ||
    !existing ||
    ((chooseAgain || existing.choice === null) && !holdsWork({ ...existing, choice: null }))
  ) {
    const rest = { ...draft.rows };
    delete rest[String(index)];
    return { ...draft, rows: rest, reopened: nextReopened };
  }
  if (chooseAgain) {
    const currentContext = rowContextText(row);
    return {
      ...draft,
      rows: {
        ...draft.rows,
        [String(index)]: {
          choice: null,
          text: existing.text,
          ...(existing.changed !== undefined && { changed: existing.changed }),
          baseAnsweredAt: rowRevision(row),
          ...(currentAsk ? { baseAsk: currentAsk } : {}),
          baseContext: currentContext,
          ...(row.sourceHash ? { baseSourceHash: row.sourceHash } : {}),
        },
      },
      reopened: nextReopened,
    };
  }
  const currentContext = rowContextText(row);
  return {
    ...draft,
    rows: {
      ...draft.rows,
      [String(index)]: {
        ...existing,
        baseAnsweredAt: rowRevision(row),
        ...(currentAsk ? { baseAsk: currentAsk } : {}),
        baseContext: currentContext,
        ...(row.sourceHash ? { baseSourceHash: row.sourceHash } : {}),
      },
    },
    reopened: nextReopened,
  };
}

// ---- A default that several questions share ----

/** A default that stands once above the questions that it is for, in place of on each of them. */
export interface SharedDefault {
  key: string;
  rows: RowModel[];
  /** Those that a press on it answers now: nothing else is chosen or typed for them, here or in the reply box. */
  takes: RowModel[];
  /** Which ones, as in "Default for both:". */
  lead: string;
  /** It only waits, so there is nothing to press. */
  waits: boolean;
  isPicked: boolean;
  /** The press as each of them has it, once it is chosen for any. */
  chosen?: Press;
}

/** "question 1", "questions 1 and 3", or their first words where a number names no question or another one too. */
function questionNames(some: RowModel[], inView: RowModel[]): string {
  const isClear = some.every(({ number, numbered }) => numbered && !inView.some((row) => row.numbered && row.number === number && !some.some(({ index }) => index === row.index)));
  const names = isClear ? [...new Set(some.map(({ number }) => String(number)))] : some.map(({ ask, number }) => rowName({ ask: plainWords(ask), number, numbered: false }));
  const list = [names.slice(0, -1).join(', '), names.at(-1)!].filter(Boolean).join(' and ');
  return isClear ? `question${names.length > 1 ? 's' : ''} ${list}` : list;
}

/** The defaults that several of these questions share. `placed`: the open ones of one list as they stand there. `inView`: all that are open and to be seen, as they are. */
export function sharedDefaults(placed: RowModel[], inView: RowModel[], draft: DecisionDraft, lines: ReadonlyMap<number, string>): SharedDefault[] {
  const isChosen = (row: RowModel) => Boolean(approvesDefault(row)) && chosenPress(row, draft.rows[row.index]) === approvesDefault(row);
  return [...new Set(placed.flatMap(({ sameDefault }) => sameDefault ?? []))].flatMap((key) => {
    const rows = placed.filter(({ sameDefault }) => sameDefault === key);
    if (rows.length < 2) return [];
    const waits = onlyWaits(rows[0]);
    const takes = waits ? [] : inView.filter((row) => row.sameDefault === key && rows.some(({ index }) => index === row.index) && !lines.has(row.index) &&
      !isRowDraftStale(row, draft.rows[row.index], draft.reopened.includes(row.index)) && (!holdsWork(draft.rows[row.index]) || isChosen(row)));
    const named = takes.length > 0 ? takes : rows;
    const chosen = takes.filter(isChosen);
    const isAll = named.length > 1 && named.length === inView.length;
    const which = !isAll ? questionNames(named, inView) : named.length === 2 ? 'both' : `all ${named.length}`;
    return [{
      key, rows, takes, waits, isPicked: takes.length > 0 && chosen.length === takes.length, ...(chosen.length > 0 && { chosen: approvesDefault(chosen[0]) }),
      lead: waits ? `${UNTIL}, for ${which}:` : `Default for ${which}:`,
    }];
  });
}

/** A row whose default stands above it, for several questions. It has no words and no button for that. */
export const withoutDefault = (row: RowModel): RowModel => ({
  ...row, hasDefault: false, defaultAction: '', own: null, note: null, proposal: 'none', presses: row.presses.filter((press) => press !== approvesDefault(row)),
  ...(row.reading && { reading: { ...row.reading, default: null } }),
});

/** Mark every safe row as "use default" without touching rows the operator already set. */
export function selectSafeDefaults(rows: RowModel[], draft: DecisionDraft): DecisionDraft {
  const next: Record<string, RowDraft> = { ...draft.rows };
  for (const row of safeDefaultRows(rows, draft)) {
    const current = next[String(row.index)];
    if (current?.choice) continue;
    const hasLegacyDraft = draft.reopened.includes(row.index) || holdsWork(current);
    const baseAnsweredAt =
      current?.baseAnsweredAt !== undefined
        ? current.baseAnsweredAt
        : hasLegacyDraft
          ? null
          : rowRevision(row);
    const baseAsk =
      current?.baseAsk !== undefined ? current.baseAsk : hasLegacyDraft ? undefined : rowAskText(row);
    const baseContext =
      current?.baseContext !== undefined ? current.baseContext : hasLegacyDraft ? undefined : rowContextText(row);
    const baseSourceHash =
      current?.baseSourceHash !== undefined ? current.baseSourceHash : hasLegacyDraft ? undefined : row.sourceHash;
    const press = defaultPress(row)!;
    next[String(row.index)] = {
      ...chosenAs(press),
      text: current?.text ?? '',
      ...(current?.changed !== undefined && { changed: current.changed }),
      baseAnsweredAt,
      ...(press.choice === 'default' && { baseDefaultAction: rowDefaultAction(row) }),
      ...(baseAsk !== undefined ? { baseAsk } : {}),
      ...(baseContext !== undefined ? { baseContext } : {}),
      ...(baseSourceHash !== undefined ? { baseSourceHash } : {}),
    };
  }
  return { ...draft, rows: next };
}

export interface BuiltSelections {
  selections: DecisionSelection[];
  /** Rows that are chosen but cannot be sent yet, with the reason. */
  problems: { index: number; number: number; message: string }[];
}

/**
 * One answer to send, with all that the person saw of its question, so the server can refuse it if that changed since.
 * A `default` or an `approve` always carries the exact proposal. An answer that asks for a second press got one: the
 * card shows what it does, and sends only what stood there then.
 */
export function selectionFor(row: RowModel, answer: Answer, draft: DecisionDraft): DecisionSelection {
  const { index } = row;
  const entry = draft.rows[String(index)];
  // A word that the reading has too answers the question as it stands now.
  const base = asReadSince(row, entry);
  const expectedHash = base?.baseSourceHash ?? row.sourceHash;
  const seen = {
    expectedAsk: base?.baseAsk ?? rowAskText(row),
    expectedContext: base?.baseContext ?? rowContextText(row),
    ...(expectedHash && { expectedItemHash: expectedHash }),
    // What the person says here counts more than their earlier words that settled it.
    expectedPriorAnsweredAt: settledByWords(row) ? rowRevision(row)
      : entry?.baseAnsweredAt !== undefined ? entry.baseAnsweredAt
        : draft.reopened.includes(index) || holdsWork(entry) ? null : rowRevision(row),
  };
  if (answer === 'override') return { index, choice: answer, overrideText: entry?.text.trim(), ...seen };
  if (isNotNow(answer)) return { index, choice: 'hold', until: answer.until, ...seen };
  const { choice, offered, once, sent, says } = answer;
  // Without a reading the server knows no such answer. The word goes out as if the person had written it.
  if (choice === 'offered' && !row.reading) return { index, choice: 'override', overrideText: says, quoted: true, ...(once && { confirmed: true }), ...seen };
  if (choice === 'offered') {
    const changed = sent && entry?.changed?.trim();
    return { index, choice, offered, reading: row.readingId, ...(once && { confirmed: true }), ...(changed && { overrideText: changed }), ...seen };
  }
  if (choice === 'done') return { index, choice, ...(once && { confirmed: true }), ...seen };
  const proposal = (entry?.choice === choice ? entry.baseDefaultAction : undefined) ?? rowDefaultAction(row, choice);
  return { index, choice, ...(choice === 'approve' && row.sensitive && { awaitOperator: true }), expectedDefaultAction: proposal, ...seen };
}

/** The decisions to send, from the draft. A choice the row does not offer is dropped: it can only come from a stale draft. */
export function buildSelections(rows: RowModel[], draft: DecisionDraft): BuiltSelections {
  const selections: DecisionSelection[] = [];
  const problems: BuiltSelections['problems'] = [];
  for (const row of rows) {
    if (!isPending(row, draft)) continue;
    const entry = draft.rows[String(row.index)];
    const answer: Answer | undefined = entry?.choice === 'override' ? 'override'
      : entry?.choice === 'hold' && choicesFor(row).includes('hold') ? { choice: 'hold', until: entry.until ?? null } : chosenPress(row, entry);
    if (!answer) continue;
    const lacks = answer === 'override' ? !entry.text.trim() && ['your answer', 'Write your answer first']
      // It was chosen some days ago.
      : isNotNow(answer) ? answer.until !== null && answer.until < tomorrowLocalDate() && ['a later day', 'Pick a later day first']
        : answer.sent && entry.changed?.trim() === '' && ['the text that you sent', 'Write the text that you sent first'];
    if (lacks) problems.push({ index: row.index, number: row.number, message: rows.length > 1 ? `${rowName(row)} needs ${lacks[0]}` : lacks[1] });
    else selections.push(selectionFor(row, answer, draft));
  }
  return { selections, problems };
}

interface ConflictedDraft {
  currentDraft: DecisionDraft;
  previousDraft?: DecisionDraft | null;
  submittedDecisions?: DecisionSelection[];
  /** The numbers of the questions it answers. */
  submittedNumbers?: Numbers;
  refreshedCard: Pick<InboxCard, 'kind' | 'status' | 'askMessageId' | 'items' | 'metadata' | 'askReading'>;
}

/**
 * Reconciles Tab A's unsent decision draft after a `409 Conflict` refresh:
 * - Drops any staged or reopened entry for items that are now answered/changed on the refreshed card
 *   so Tab B's confirmed answers render immediately (never staying stale or reopened).
 * - Preserves Tab A's staged choices, override text, and composer note for items that are STILL
 *   unanswered after the refresh.
 * - Everything typed that has no place left goes to the note, each answer with the number of its item:
 *   the ask changed, the card closed, or another window answered that item.
 */
export function reconcileDecisionDraftAfterConflict(args: ConflictedDraft): DecisionDraft {
  const { currentDraft, previousDraft, submittedDecisions = [], submittedNumbers, refreshedCard } = args;
  const askMessageId = refreshedCard.askMessageId ?? null;
  const sameAsk = !previousDraft || (previousDraft.askMessageId ?? null) === askMessageId;
  const rows = rowsThatStillFit({ ...args, submittedDecisions: sameAsk ? submittedDecisions : [] });
  /** What was typed, without what its row still holds. */
  const placeless = (typed: DecisionDraft['rows']): DecisionDraft['rows'] => Object.fromEntries(Object.entries(typed).map(([index, row]) => {
    const kept = rows[index];
    const text = kept?.text.trim() === row.text.trim() ? '' : row.text;
    return [index, { ...row, text, changed: kept?.changed?.trim() === row.changed?.trim() ? undefined : row.changed }];
  }));

  const refused = Object.fromEntries(submittedDecisions.map(({ index, choice, quoted, overrideText = '' }) =>
    [index, quoted ? { ...(previousDraft?.rows[index] ?? { text: '' }), choice: null } : { ...previousDraft?.rows[index], choice, ...(choice !== 'offered' ? { text: overrideText } : { text: '', ...(overrideText && { changed: overrideText }) }) }]));
  const numbers = refreshedCard.items.map(shownNumber);
  const numbersThen = submittedNumbers ?? numbers;
  const since = typedText({ ...currentDraft, rows: placeless(currentDraft.rows) },
    (currentDraft.askMessageId ?? null) === askMessageId ? numbers : numbersThen);
  const back = typedPieces({ rows: placeless({ ...previousDraft?.rows, ...refused }), note: previousDraft?.note ?? '' }, numbersThen)
    .filter((piece) => !`\n${since}\n`.includes(`\n${piece.trim()}\n`));
  const note = [back.join('\n'), since].filter(Boolean).join('\n\n');

  const askChanged = !sameAsk || submittedDecisions.some(({ index, expectedAsk, expectedContext }) => {
    const { ask, context } = refreshedCard.items[index] ?? { ask: '', context: '' };
    return (expectedAsk ?? ask).trim() !== ask.trim() || (expectedContext ?? context ?? '').trim() !== (context ?? '').trim();
  });
  // Never keep externally answered/updated items reopened after a conflict refresh.
  return { ...withNote(emptyDraft(askMessageId), note, currentDraft.askChanged ?? (askChanged && back.length > 0 ? 'text' : undefined)), rows };
}

/** The staged answers that still fit the card: the same ask, an item nobody answered since, its question unchanged. */
function rowsThatStillFit({ currentDraft, previousDraft, submittedDecisions = [], refreshedCard }: ConflictedDraft): DecisionDraft['rows'] {
  const refreshedAskId = refreshedCard.askMessageId ?? null;
  if (refreshedCard.status !== 'open') {
    return {};
  }

  const answeredNow = readAnswered(refreshedCard);
  const byWords = (idx: number) => answeredNow[idx]?.by === 'words';
  // What the person's own words settled gives way to what they chose here.
  const latestAnswered = (idx: number) => Boolean(answeredNow[idx]) && !byWords(idx);
  const latestRevisions = readRevisions(refreshedCard);
  const priorBaseFor = (idx: number): string | null | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseAnsweredAt
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedPriorAnsweredAt;
    return fromSubmitted;
  };
  const revisionChanged = (idx: number): boolean => {
    const latestRev = latestRevisions[idx] ?? null;
    if (!latestRev || byWords(idx)) return false;
    const prior = priorBaseFor(idx) ?? null;
    return latestRev !== prior;
  };
  const latestRows = buildRowModels(refreshedCard);
  const latestDefaultFor = (idx: number, choice: DecisionChoice | null): string => (latestRows[idx] ? rowDefaultAction(latestRows[idx], choice) : '');
  const priorDefaultFor = (idx: number): string | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseDefaultAction
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedDefaultAction;
    return fromSubmitted;
  };
  const latestAskFor = (idx: number): string => (refreshedCard.items[idx]?.ask ?? '').trim();
  const latestContextFor = (idx: number): string => (refreshedCard.items[idx]?.context ?? '').trim();
  const latestSourceHashFor = (idx: number): string | undefined => refreshedCard.items[idx]?.sourceHash;
  const priorSourceHashFor = (idx: number): string | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseSourceHash
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    return submittedDecisions.find((s) => s.index === idx)?.expectedItemHash;
  };
  const priorAskFor = (idx: number): string | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseAsk
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedAsk;
    return fromSubmitted;
  };
  const priorContextFor = (idx: number): string | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseContext
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedContext;
    return typeof fromSubmitted === 'string' ? fromSubmitted : undefined;
  };
  const askChanged = (idx: number): boolean => {
    const latestHash = latestSourceHashFor(idx);
    const priorHash = priorSourceHashFor(idx);
    if (latestHash && priorHash) return priorHash !== latestHash;
    const prior = priorAskFor(idx);
    const latest = latestAskFor(idx);
    if (!latest) return false;
    if (prior === undefined) return true;
    if (prior.trim() !== latest) return true;
    const priorCtx = priorContextFor(idx);
    if (priorCtx !== undefined && priorCtx.trim() !== latestContextFor(idx)) return true;
    return false;
  };
  const defaultChanged = (idx: number, choice: DecisionChoice | null): boolean => {
    if (choice !== 'approve' && choice !== 'default') return false;
    const latestHash = latestSourceHashFor(idx);
    const priorHash = priorSourceHashFor(idx);
    if (latestHash && priorHash && priorHash === latestHash) return false;
    const prior = priorDefaultFor(idx);
    const latest = latestDefaultFor(idx, choice);
    if (prior !== undefined) return prior !== latest;
    return Boolean(latest);
  };
  /** The text that the person changed, for an item that still has one to change. */
  const changedFor = (idx: number, changed: string | undefined): Pick<RowDraft, 'changed'> =>
    changed !== undefined && latestRows[idx].presses.some(({ sent }) => sent) ? { changed } : {};
  const nextRows: Record<string, RowDraft> = {};

  // 1. Seed from the pre-submit draft (if it belonged to this same ask).
  if (previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId) {
    for (const [key, row] of Object.entries(previousDraft.rows)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= refreshedCard.items.length) continue;
      if (latestAnswered(idx) || revisionChanged(idx) || askChanged(idx) || defaultChanged(idx, row.choice)) continue;
      const press = row.choice === 'offered' ? chosenPress(latestRows[idx], row) : undefined;
      const kept: RowDraft = {
        ...(press ? chosenAs(press) : { choice: row.choice === 'offered' ? null : row.choice }),
        ...untilOf(row),
        text: row.text,
        ...changedFor(idx, row.changed),
      };
      if (!holdsWork(kept)) continue;
      const entry: RowDraft = {
        ...kept,
        baseAnsweredAt: latestRevisions[idx] ?? null,
        baseAsk: latestAskFor(idx),
        baseContext: latestContextFor(idx),
        ...(latestSourceHashFor(idx) ? { baseSourceHash: latestSourceHashFor(idx) } : {}),
      };
      if (row.choice === 'approve' || row.choice === 'default') {
        entry.baseDefaultAction = priorDefaultFor(idx) ?? latestDefaultFor(idx, row.choice);
      }
      nextRows[key] = entry;
    }
  }

  // 2. Include any still-unanswered items from the rejected payload (covers Approve all defaults too).
  for (const sel of submittedDecisions) {
    if (!Number.isInteger(sel.index) || sel.index < 0 || sel.index >= refreshedCard.items.length) continue;
    if (latestAnswered(sel.index) || revisionChanged(sel.index) || askChanged(sel.index) || defaultChanged(sel.index, sel.choice)) continue;
    const key = String(sel.index);
    if (nextRows[key]?.choice) continue;
    const row = latestRows[sel.index];
    // An answer of another reading is chosen anew. The text that the person changed for it stays.
    const press = sel.quoted ? row.presses.find(({ quoted, says }) => quoted && says === sel.overrideText)
      : sel.choice === 'offered' && sel.reading === row.readingId ? row.presses.find(({ offered }) => offered === sel.offered) : undefined;
    const kept: RowDraft = {
      ...(press ? chosenAs(press) : { choice: sel.choice === 'offered' || sel.quoted ? null : sel.choice }),
      ...untilOf(sel),
      text: sel.choice === 'override' && !sel.quoted ? (sel.overrideText ?? '') : (nextRows[key]?.text ?? ''),
      ...changedFor(sel.index, sel.choice === 'offered' ? sel.overrideText : nextRows[key]?.changed),
    };
    if (!holdsWork(kept)) continue;
    const entry: RowDraft = {
      ...kept,
      baseAnsweredAt: latestRevisions[sel.index] ?? null,
      baseAsk: latestAskFor(sel.index),
      baseContext: latestContextFor(sel.index),
      ...(latestSourceHashFor(sel.index) ? { baseSourceHash: latestSourceHashFor(sel.index) } : {}),
    };
    if (sel.choice === 'approve' || sel.choice === 'default') {
      entry.baseDefaultAction =
        sel.expectedDefaultAction !== undefined
          ? sel.expectedDefaultAction
          : latestDefaultFor(sel.index, sel.choice);
    }
    nextRows[key] = entry;
  }

  // 3. Preserve any fresh edits the operator made while the 409 request was in flight (only for still-unanswered items).
  if ((currentDraft.askMessageId ?? null) === refreshedAskId) {
    for (const [key, row] of Object.entries(currentDraft.rows)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= refreshedCard.items.length) continue;
      if (latestAnswered(idx)) continue;
      if (!holdsWork(row)) continue;
      const entry: RowDraft = {
        choice: row.choice,
        text: row.text,
        ...(row.choice === 'offered' && { offered: row.offered, says: row.says, ...(row.quoted && { quoted: row.quoted }) }),
        ...untilOf(row),
        ...changedFor(idx, row.changed),
        baseAnsweredAt:
          row.baseAnsweredAt !== undefined ? row.baseAnsweredAt : (latestRevisions[idx] ?? null),
      };
      if (row.baseDefaultAction !== undefined) {
        entry.baseDefaultAction = row.baseDefaultAction;
      }
      if (row.baseAsk !== undefined) {
        entry.baseAsk = row.baseAsk;
      } else if (nextRows[key]?.baseAsk !== undefined) {
        entry.baseAsk = nextRows[key].baseAsk;
      }
      if (row.baseContext !== undefined) {
        entry.baseContext = row.baseContext;
      } else if (nextRows[key]?.baseContext !== undefined) {
        entry.baseContext = nextRows[key].baseContext;
      }
      if (row.baseSourceHash !== undefined) {
        entry.baseSourceHash = row.baseSourceHash;
      } else if (nextRows[key]?.baseSourceHash !== undefined) {
        entry.baseSourceHash = nextRows[key].baseSourceHash;
      }
      nextRows[key] = entry;
    }
  }

  return nextRows;
}

/**
 * The ask text for the first selected decision row (in item order), used as the `[Re: ...]`
 * context prefix when previewing or dispatching `/decide` selections so partial answers and
 * reopened overrides always reference the item being answered, never an unselected card summary.
 */
export function selectedDecisionAsk(
  rows: Pick<RowModel, 'index' | 'ask' | 'reading'>[],
  selections: Pick<DecisionSelection, 'index'>[]
): string | null {
  if (selections.length === 0) return null;
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  const ordered = selections.slice().sort((a, b) => a.index - b.index);
  for (const selection of ordered) {
    const row = byIndex.get(selection.index);
    const ask = row && askedWords(row).trim();
    if (ask) return ask;
  }
  return null;
}

/**
 * True when the active decision surface spans more than one item (`|unansweredIndices ∪ selectedIndices| > 1`),
 * matching the server's `[Re: ...]` reply-context rule when reopening an answered item alongside an unanswered one.
 */
export function hasMultipleDecisionAsksInPlay(
  rows: Pick<RowModel, 'index' | 'answered'>[],
  selections: Pick<DecisionSelection, 'index'>[]
): boolean {
  const active = new Set<number>();
  for (const row of rows) {
    if (row.answered === null) active.add(row.index);
  }
  for (const sel of selections) {
    active.add(sel.index);
  }
  return active.size > 1;
}

export function decisionContextCard<
  T extends { summary: string; title: string; buriedTurns: number; askCreatedAt: string },
>(
  card: T,
  rows: Pick<RowModel, 'index' | 'ask'>[],
  selections: Pick<DecisionSelection, 'index'>[]
): T {
  const ask = selectedDecisionAsk(rows, selections);
  return ask ? { ...card, summary: ask } : card;
}

type Typed = Pick<DecisionSelection, 'choice' | 'overrideText'>;
const typedOn = (s: Typed): string => (s.choice === 'override' ? s.overrideText ?? '' : '');
/** Whether these words, typed on an item, move it to another day. That is no answer to it. */
const isMove = (s: Typed): boolean => movesItem(typedOn(s));

/** Whether an item stays open after this answer: it is deferred, moved to another day, waits for the person, or asks for what is missing. */
const leavesItOpen = (s: DecisionSelection): boolean =>
  s.choice === 'hold' || Boolean(s.awaitOperator) || (s.choice === 'offered' && s.offered === 'missing') || isMove(s);

/** Whether sending these selections answers every item and so closes the card. "Move it to Tuesday" beside them is about the only one there is. */
export function willResolve(rows: RowModel[], selections: DecisionSelection[], note = ''): boolean {
  if (rows.length === 0) return false;
  if (selections.some(leavesItOpen) || (rows.length === 1 && lineThatMovesIt(note) !== null)) return false;
  const sent = new Set(selections.map((s) => s.index));
  return rows.every((row) => sent.has(row.index) || row.answered !== null);
}

/** How many items stay open after sending these selections. */
export function remainingAfter(rows: RowModel[], selections: DecisionSelection[]): number {
  const closing = new Set(selections.filter((s) => !leavesItOpen(s)).map((s) => s.index));
  const holding = new Set(selections.filter(leavesItOpen).map((s) => s.index));
  return rows.filter((row) => holding.has(row.index) || (!closing.has(row.index) && row.answered === null)).length;
}

/** What Send does to the card, or what has to be done before it. What the lines in the reply box settle, nobody knows before they are read. */
export function outcomeWords(
  rows: RowModel[],
  draft: DecisionDraft,
  { selections, problems }: BuiltSelections,
  staleRows: RowModel[],
  /** Those of the whole card, when `rows` are the ones of a single day. */
  all = rows
): string {
  const multi = rows.length > 1;
  if (staleRows.length > 0) {
    const newDefaults = staleRows.every(
      (row) => rowDraftStaleReason(row, draft.rows[String(row.index)], draft.reopened.includes(row.index)) === 'default_changed'
    );
    if (staleRows.length > 1) {
      return newDefaults ? `${staleRows.length} defaults changed. Review them first.` : `${staleRows.length} questions changed meanwhile. Review them first.`;
    }
    const name = rowName(staleRows[0]);
    if (newDefaults) return `The default${multi ? ` of ${name.replace(/^Q/, 'q')}` : ''} changed. Review it first.`;
    return `${multi ? name : 'This question'} changed meanwhile. Review it first.`;
  }
  if (problems.length > 0) return problems[0].message;
  if (linesFor(rows, draft).size > 0) return '';
  if (willResolve(rows, selections, multi ? '' : draft.note)) {
    const others = remainingAfter(all, selections);
    if (others > 0) return others === 1 ? '1 question stays open' : `${others} questions stay open`;
    // Only a reader can tell what "Move the standup too" is about, and an item that it moves is open again.
    const mayMove = [draft.note, ...selections.map(typedOn)].some(movesAway);
    return mayMove ? 'Closes the card, unless your words move something' : 'Closes the card';
  }
  if (!multi && all.length === 1) return 'The card stays open';
  const left = remainingAfter(all, selections);
  return left === 1 ? '1 question stays open' : `${left} questions stay open`;
}

/** What "Not now" does, before anything goes out. */
export const NOT_NOW_DOES = 'It stays open here, and the agent is told not to act on it yet.';

/** What the agent gets for a press. With a text that the person changed it tells that one. */
export const pressWords = (row: RowModel, { choice, offered, sent, says }: Press, changed?: string): string =>
  sent && changed?.trim() ? choiceWords(row, { choice, offered, overrideText: changed.trim() }) : says;

/** What the agent gets for a choice. With a `prefix` it says which question that is for. */
function choiceWords(row: RowModel, selection: Omit<DecisionSelection, 'index'>, prefix = ''): string {
  if (selection.awaitOperator) return `${prefix}I approve the plan. Wait for me to complete this step.`;
  switch (selection.choice) {
    case 'default': {
      if (row.own?.rests) return agreesToWait(row.own.text, prefix ? row.number : null);
      const taken = rowDefaultAction(row);
      return prefix ? `${prefix}Default: ${taken}` : `Go with your default: ${taken}`;
    }
    case 'approve':
      return row.hasDefault ? `${prefix}Approved: ${row.defaultAction}` : `${prefix}Approved. Please proceed.`;
    case 'override':
      return `${prefix}${prefix && !isMove(selection) ? 'Answer: ' : ''}${(selection.overrideText ?? '').trim()}`;
    case 'done':
      return doneAnswerText(row.ask, prefix);
    case 'hold':
      return `${prefix}${putOffWords(selection.until)}`;
    case 'offered':
      return `${prefix}${offeredWords(row, selection) ?? ''}`;
  }
}

/**
 * The message the agent will receive, built the way the server builds it: lane, decisions in
 * item order, the note, then the attached files. Shown as a live preview before sending, so
 * the wording here follows `server/src/services/decisions.ts` line for line.
 */
export function previewReply(
  rows: RowModel[],
  selections: DecisionSelection[],
  opts: { note?: string; lane?: 'min' | 'max' | null; attachments?: string[] } = {}
): string {
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  const lines = selections
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((selection) => {
      const row = byIndex.get(selection.index);
      return row ? choiceWords(row, selection, itemPrefix({ ...row, itemNumber: row.number }, row.index, rows.length > 1)) : '';
    })
    .filter(Boolean);

  const sections: string[] = [];
  if (opts.lane) sections.push(`${opts.lane} lane`);
  if (lines.length > 0) sections.push(lines.join('\n'));
  const note = (opts.note ?? '').trim();
  if (note) sections.push(note);
  if (opts.attachments && opts.attachments.length > 0) {
    sections.push(`Attached files:\n${opts.attachments.map((name) => `- ${name}`).join('\n')}`);
  }
  return sections.join('\n\n').trim();
}

/** `Send 3 answers + note`, `Send 1 answer`, `Send note`, `Send 2 files`. */
export function sendSummary(answers: number, hasNote: boolean, files: number): string {
  const parts: string[] = [];
  if (answers > 0) parts.push(`${answers} ${answers === 1 ? 'answer' : 'answers'}`);
  if (hasNote) parts.push('note');
  if (files > 0) parts.push(`${files} ${files === 1 ? 'file' : 'files'}`);
  return parts.length === 0 ? 'Send' : `Send ${parts.join(' + ')}`;
}

/** What stands in the reply box and goes out with an answer. */
export interface Rides {
  hasNote: boolean;
  files: number;
  lane: 'min' | 'max' | null;
}

/** All that goes with an answer: "your note, 2 files, max lane". */
export const ridesWords = ({ hasNote, files, lane }: Rides): string =>
  [hasNote && 'your note', files > 0 && `${files} ${files === 1 ? 'file' : 'files'}`, lane && `${lane} lane`].filter(Boolean).join(', ');

/** The line beside Send: with one answer the very words that go out, else how many do, and all that goes with them. */
export function sendsWords(all: RowModel[], selections: DecisionSelection[], { hasNote, files, lane }: Rides): string {
  const words = `${sendSummary(selections.length, hasNote, files).replace('Send', 'Sends')}${lane ? ` + ${lane} lane` : ''}`;
  return selections.length === 1 ? words.replace('1 answer', () => `“${previewReply(all, selections)}”`) : words;
}

export { draftStorageKey } from '@/lib/draft-store';

/**
 * A draft for storage, with the numbers of its questions: once the ask has changed, the card no longer has them. With
 * a `title` too, for the day when the card itself is gone.
 */
export const storedDraft = (
  draft: DecisionDraft,
  items: InboxCard['items'],
  title?: string,
  carried?: Record<string, string>,
  group?: string | null
): string =>
  JSON.stringify({
    ...draft,
    ...(items.length > 1 && { numbers: items.map(shownNumber) }),
    title,
    ...(group ? { group } : {}),
    ...(carried && Object.keys(carried).length > 0 && { carried }),
  });

/** The numbers of the questions that a stored draft was written for. */
export const numbersOf = ({ numbers }: { numbers?: unknown }): Numbers =>
  (Array.isArray(numbers) ? numbers : []).map((number: unknown, index) => (number === null || Number.isInteger(number) ? number as number | null : index + 1));

/** A stored draft, read back defensively: storage can hold anything. `question` is the hash of the words the card has now. */
export function parseStoredDraft(raw: string | null, askMessageId: string | null, question: string | null = null): DecisionDraft {
  if (!raw) return emptyDraft(askMessageId);
  try {
    const parsed = JSON.parse(raw) as (Partial<DecisionDraft> & { numbers?: unknown }) | null;
    if (!parsed || typeof parsed !== 'object') return emptyDraft(askMessageId);
    const rows: Record<string, RowDraft> = {};
    const valid: DecisionChoice[] = ['default', 'approve', 'override', 'hold', 'done'];
    for (const [key, value] of Object.entries(parsed.rows ?? {})) {
      if (!/^\d+$/.test(key) || !value || typeof value !== 'object') continue;
      const { offered, says } = value;
      const read = value.choice === 'offered' && typeof says === 'string' && (offered === 'default' || offered === 'missing' || Number.isInteger(offered));
      const choice = read || valid.includes(value.choice as DecisionChoice) ? (value.choice as DecisionChoice) : null;
      const baseAnsweredAt =
        typeof value.baseAnsweredAt === 'string'
          ? value.baseAnsweredAt
          : value.baseAnsweredAt === null
            ? null
            : undefined;
      const baseDefaultAction =
        typeof value.baseDefaultAction === 'string' ? value.baseDefaultAction : undefined;
      const baseAsk = typeof value.baseAsk === 'string' ? value.baseAsk : undefined;
      const baseContext = typeof value.baseContext === 'string' ? value.baseContext : undefined;
      const baseSourceHash = typeof value.baseSourceHash === 'string' ? value.baseSourceHash : undefined;
      const rowDraft: RowDraft = { choice, text: typeof value.text === 'string' ? value.text : '' };
      if (read) Object.assign(rowDraft, { offered, says, ...(value.quoted === true && { quoted: true }) });
      if (choice === 'hold' && (value.until === null || /^\d{4}-\d{2}-\d{2}$/.test(value.until ?? ''))) rowDraft.until = value.until;
      if (typeof value.changed === 'string') rowDraft.changed = value.changed;
      if (baseAnsweredAt !== undefined) rowDraft.baseAnsweredAt = baseAnsweredAt;
      if (baseDefaultAction !== undefined) rowDraft.baseDefaultAction = baseDefaultAction;
      if (baseAsk !== undefined) rowDraft.baseAsk = baseAsk;
      if (baseContext !== undefined) rowDraft.baseContext = baseContext;
      if (baseSourceHash !== undefined) rowDraft.baseSourceHash = baseSourceHash;
      rows[key] = rowDraft;
    }
    const note = typeof parsed.note === 'string' ? parsed.note : '';
    const markOf = (value: unknown) => MARKS.find((one) => one === value);
    const mark = markOf(parsed.askChanged);
    const placesOf = (value: unknown) => (Array.isArray(value) && value.length > 0 && value.every(Number.isInteger) ? value as number[] : undefined);
    const typedFor = placesOf(parsed.typedFor);
    const notes = Object.fromEntries(Object.entries(parsed.notes ?? {}).flatMap(([key, value]): [string, RowNote][] =>
      (/^\d+$/.test(key) && typeof value?.note === 'string' ? [[key, rowNote({ note: value.note, askChanged: markOf(value.askChanged), typedFor: placesOf(value.typedFor) })]] : [])));
    const answers = typeof parsed.question === 'string' ? parsed.question : null;
    // A draft written against an older ask answers questions that are no longer on the card, so its choices
    // go. Everything typed stays as the note, marked, each answer with the number of its question.
    if ((parsed.askMessageId ?? null) !== askMessageId || (question && answers && answers !== question)) {
      const kept = typedText({ rows, note, notes }, numbersOf(parsed));
      const askChanged = [mark, ...Object.values(notes).map((one) => one.askChanged)].some((one) => one === 'reply' || one === 'again') ? 'reply' : 'text';
      return kept.trim() ? { ...emptyDraft(askMessageId), note: kept, askChanged } : emptyDraft(askMessageId);
    }
    const reopened = Array.isArray(parsed.reopened)
      ? parsed.reopened.filter((n): n is number => Number.isInteger(n) && n >= 0)
      : [];
    return {
      askMessageId,
      rows,
      reopened,
      note,
      ...(answers ? { question: answers } : {}),
      // A choice alone can have reached the agent too.
      ...(mark && (note.trim() || mark === 'again') ? { askChanged: mark } : {}),
      ...(typedFor && note.trim() && { typedFor }),
      ...(Object.keys(notes).length > 0 && { notes }),
    };
  } catch {
    return emptyDraft(askMessageId);
  }
}

/** An ID that no ask has. */
const NO_ASK = '';
/** Everything typed in a stored box as one text, whatever its card asks now. */
export const typedIn = (raw: string | null): Pick<DecisionDraft, 'note' | 'askChanged'> => {
  const { note, askChanged } = parseStoredDraft(raw, NO_ASK);
  return { note, askChanged };
};

/** What the card of a stored box was called. */
export const titleIn = (raw: string | null): string | null => {
  try {
    const title = (JSON.parse(raw ?? 'null') as { title?: unknown } | null)?.title;
    return typeof title === 'string' ? title : null;
  } catch {
    return null;
  }
};

/** The group the card of a stored box stood in, when saved. */
export const groupIn = (raw: string | null): string | null => {
  try {
    const group = (JSON.parse(raw ?? 'null') as { group?: unknown } | null)?.group;
    return typeof group === 'string' && group ? group : null;
  } catch {
    return null;
  }
};

/** Text already moved into a stored box from earlier cards, by their ID, so a slower window updates it instead of doubling it. */
export const carriedIn = (raw: string | null): Record<string, string> => {
  try {
    const value = (JSON.parse(raw ?? 'null') as { carried?: unknown } | null)?.carried;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
};

/**
 * What stays of a draft once a message set out. A text for somebody that the person changed, and that did not go along, is still
 * theirs while its question is open, such as after "Not now". Without it "Done" would name the agent's text.
 */
export function withoutSent(draft: DecisionDraft, sent: readonly DecisionSelection[], askMessageId: string | null): DecisionDraft {
  const rows = Object.fromEntries(Object.entries(draft.rows).flatMap(([index, row]) => {
    const answer = sent.find((one) => String(one.index) === index);
    if (row.changed === undefined || (answer && !leavesItOpen(answer))) return [];
    const { changed, baseAnsweredAt, baseAsk, baseContext } = row;
    return [[index, answer ? { ...EMPTY_ROW, changed, baseAnsweredAt, baseAsk, baseContext } : row]];
  }));
  return { ...emptyDraft(askMessageId), rows };
}

/** Nothing chosen, nothing typed, nothing reopened: not worth keeping in storage. */
export function isDraftEmpty(draft: DecisionDraft): boolean {
  return (
    draft.note.trim() === '' &&
    !Object.values(draft.notes ?? {}).some(({ note }) => note.trim() !== '') &&
    draft.reopened.length === 0 &&
    !Object.values(draft.rows).some(holdsWork)
  );
}
