import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { askTextHash } from '@dusk/shared';
import { groupOf } from '@dusk/shared/groups';
import { draftStorageKey, readCardDraft, subscribeCardDrafts, writeCardDraft } from '@/lib/draft-store';
import type { DecisionChoice, DecisionSelection } from '@/lib/api';
import { cardSource } from '@/lib/card-kinds';
import { asksNothing } from '@/lib/card-request';
import type { InboxCard } from '@/lib/types';
import { allOf, type CardPart, type CardRow } from '@/lib/urgency';
import {
  asReadSince,
  applyReviewLatestToDraft,
  buildRowModels,
  buildSelections,
  carriedIn,
  chosenAs,
  draftOfRow,
  EMPTY_ROW,
  emptyDraft,
  holdsWork,
  isDraftEmpty,
  isRowDraftStale,
  openedByWords,
  parseStoredDraft,
  pendingRows,
  rowAskText,
  rowContextText,
  rowDefaultAction,
  rowRevision,
  selectSafeDefaults,
  storedDraft,
  type DecisionDraft,
  typedIn,
  type NotNow,
  type Press,
  withLinesFirst,
  withNote,
  withNoteAlong,
  withoutAgain,
  withoutSent,
  withOpenTexts,
  withRowDraft,
  type RowDraft,
  type RowModel,
} from './logic';

/**
 * The words that an answer to a paired machine's card is for, as a hash. Null for every other card, for one whose agent
 * asks nothing now, and for a closed one, whose text arrives cut short.
 */
export const wordsAsked = (card: InboxCard | null): string | null =>
  card?.status === 'open' && card.metadata?.environment && !asksNothing(card) ? askTextHash(card) : null;

/** Open and snoozed cards keep their full box (choices and note); closed cards show no questions, so there everything typed is one text. */
const keepsBox = (card: InboxCard | null): boolean => card?.status === 'open' || card?.status === 'snoozed';

/** What stands in the box of a card. A closed one shows no questions, so there everything typed is one text. */
const inBox = (raw: string | null, askMessageId: string | null, question: string | null, keeps: boolean): DecisionDraft =>
  keeps ? parseStoredDraft(raw, askMessageId, question) : { ...emptyDraft(askMessageId), ...typedIn(raw) };

const readStored = (card: CardRow, question: string | null): DecisionDraft =>
  draftOfRow(inBox(readCardDraft(draftStorageKey(card.id)), card.askMessageId ?? null, question, keepsBox(card)), card.part);

/** Whether something is typed or chosen for a card, open or not, that was not sent. */
export const hasDraft = (card: InboxCard): boolean => !isDraftEmpty(readStored(card, wordsAsked(card)));

/** Changes what stands in the box of a card, or of one row of it, starting from what is there now: another window or spoken words can have changed it. */
export function changeDraft(
  card: CardRow,
  to: (current: DecisionDraft) => DecisionDraft,
  question = wordsAsked(card),
  carried?: Record<string, string>
): void {
  const key = draftStorageKey(card.id);
  const raw = readCardDraft(key);
  const whole = inBox(raw, card.askMessageId ?? null, question, keepsBox(card));
  const current = draftOfRow(whole, card.part);
  const changed = to(current);
  if (changed === current) return;
  writeDraft(card, withRowDraft(whole, card.part, changed), question, carried ?? carriedIn(raw));
}

function writeDraft(card: InboxCard, next: DecisionDraft, question: string | null, carried: Record<string, string>): void {
  // A blank alone counts as nothing, but it stays, or nobody could begin with one.
  const isEmpty = next.note === '' && !next.notes && isDraftEmpty(next);
  writeCardDraft(
    draftStorageKey(card.id),
    isEmpty ? null : storedDraft(question ? { ...next, question } : next, card.items, cardSource(card), carried, groupOf(card))
  );
}

const FIRST_QUESTION: CardPart = { first: 0, shows: [0] };

/** Takes the text of an open row along when its questions become others, as when a plan finds that one of them is for another day. */
function carryNote(card: InboxCard, before: CardPart | undefined, now: CardPart | undefined, question: string | null): void {
  const raw = readCardDraft(draftStorageKey(card.id));
  const whole = inBox(raw, card.askMessageId ?? null, question, keepsBox(card));
  const next = withNoteAlong(whole, before, now);
  if (next !== whole) writeDraft(card, next, question, carriedIn(raw));
}

/**
 * The operator's work in progress on one card: a choice and an override text per item, the
 * composer's note, and which answered items were opened again. The browser keeps it under
 * `ci.draft.<cardId>`, and every window shows what stands there. When the agent asks again the
 * choices are thrown away, since they do not fit the new ask; everything typed is kept as the note,
 * marked `askChanged`, so the composer can say the ask changed.
 *
 * Only a change by the person writes. Two windows can know different asks of one card for a moment,
 * and each would write over the other for ever if reading it wrote what fits its own.
 *
 * On a row with the questions of one day, `rows` and the draft are those of the row, and `all` are the questions of the card.
 */
export function useDecisionDraft(card: CardRow | null) {
  const askMessageId = card?.askMessageId ?? null;
  const question = useMemo(() => wordsAsked(card), [card]);
  const keeps = keepsBox(card);
  const key = card ? draftStorageKey(card.id) : null;
  const read = () => (key === null ? null : readCardDraft(key));
  const stored = useSyncExternalStore(subscribeCardDrafts, read, read);
  const partKey = JSON.stringify(card?.part ?? null);
  const part = useMemo(() => (JSON.parse(partKey) as CardPart | null) ?? undefined, [partKey]);
  const draft = useMemo(() => draftOfRow(inBox(stored, askMessageId, question, keeps), part), [stored, askMessageId, question, keeps, part]);

  const all: RowModel[] = useMemo(() => (card ? buildRowModels(card) : []), [card]);
  const rows = useMemo(() => (part ? all.filter(({ index }) => part.shows.includes(index)) : all), [all, part]);
  const rowsRef = useRef<RowModel[]>(rows);
  rowsRef.current = rows;
  const shown = useRef({ card, question });
  shown.current = { card, question };
  const setDraft = useCallback((to: (current: DecisionDraft) => DecisionDraft) => {
    const { card, question } = shown.current;
    if (card) changeDraft(card, to, question);
  }, []);
  const before = useRef({ id: card?.id, askMessageId, question, isTyped: false });
  useLayoutEffect(() => {
    const last = before.current;
    before.current = { id: card?.id, askMessageId, question, isTyped: !isDraftEmpty(draft) };
    // What was typed for the ask before stands with the first question now, and the person looks at this row.
    if (card && part && last.isTyped && last.id === card.id && (last.askMessageId !== askMessageId || last.question !== question)) {
      carryNote(card, FIRST_QUESTION, part, question);
    }
  }, [card, askMessageId, question, draft, part]);
  const count = card?.items.length ?? 0;
  const partBefore = useRef({ part, count });
  useLayoutEffect(() => {
    const before = partBefore.current;
    partBefore.current = { part, count };
    if (card && before.part !== part) carryNote(card, before.part ?? allOf(before.count), part, question);
  }, [part, count]);
  const rowsBefore = useRef(rows);
  useLayoutEffect(() => {
    const before = rowsBefore.current;
    rowsBefore.current = rows;
    setDraft((current) => withOpenTexts(openedByWords(current, before, rows), rows));
  }, [rows, setDraft]);
  useLayoutEffect(() => setDraft((current) => withLinesFirst(rows, current)), [rows, draft, setDraft]);
  const pending = useMemo(() => pendingRows(rows, draft), [rows, draft]);
  const built = useMemo(() => buildSelections(rows, draft), [rows, draft]);
  const staleRows = useMemo(
    () =>
      rows.filter((row) =>
        isRowDraftStale(row, draft.rows[String(row.index)], draft.reopened.includes(row.index))
      ),
    [rows, draft]
  );

  /**
   * Chooses an answer. One that was read, and "Not now" with its day, come as `answer`, so another one of them is another
   * choice. The chosen one again lets go of it, except for "Not now", whose menu has a line for that.
   */
  const setChoice = useCallback((index: number, choice: DecisionChoice | null, answer?: Press | NotNow) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    const prior = currentRow ? rowRevision(currentRow) : null;
    const currentDefault = currentRow ? rowDefaultAction(currentRow, choice) : '';
    const currentAsk = currentRow ? rowAskText(currentRow) : '';
    const currentContext = currentRow ? rowContextText(currentRow) : '';
    const currentSourceHash = currentRow?.sourceHash;
    setDraft((before) => {
      const current = withoutAgain(before);
      const row = asReadSince(currentRow, current.rows[String(index)]) ?? EMPTY_ROW;
      const isSame = choice !== 'hold' && row.choice === choice && row.offered === (answer as Press | undefined)?.offered;
      const next = isSame ? null : choice;
      const isReopened = current.reopened.includes(index);
      if (next === null && !isReopened && !holdsWork({ ...row, choice: null })) {
        const rest = { ...current.rows };
        delete rest[String(index)];
        return { ...current, rows: rest };
      }
      const hadLegacyDraft = isReopened || holdsWork(row);
      const baseAnsweredAt =
        row.baseAnsweredAt !== undefined
          ? row.baseAnsweredAt
          : hadLegacyDraft
            ? null
            : prior;
      const baseAsk =
        row.baseAsk !== undefined
          ? row.baseAsk
          : hadLegacyDraft
            ? undefined
            : currentAsk || undefined;
      const baseContext =
        row.baseContext !== undefined
          ? row.baseContext
          : hadLegacyDraft
            ? undefined
            : currentContext;
      const baseSourceHash =
        row.baseSourceHash !== undefined
          ? row.baseSourceHash
          : hadLegacyDraft
            ? undefined
            : currentSourceHash;
      const nextRow: RowDraft = {
        ...(next && answer ? chosenAs(answer) : { choice: next }),
        text: row.text,
        ...(row.changed !== undefined && { changed: row.changed }),
        baseAnsweredAt,
        ...(baseAsk !== undefined ? { baseAsk } : {}),
        ...(baseContext !== undefined ? { baseContext } : {}),
        ...(baseSourceHash !== undefined ? { baseSourceHash } : {}),
      };
      if (next === 'approve' || next === 'default') {
        nextRow.baseDefaultAction = currentDefault;
      }
      return {
        ...current,
        rows: {
          ...current.rows,
          [String(index)]: nextRow,
        },
      };
    });
  }, []);

  const write = useCallback((index: number, words: Pick<RowDraft, 'text'> | Pick<RowDraft, 'changed'>) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    const prior = currentRow ? rowRevision(currentRow) : null;
    const currentAsk = currentRow ? rowAskText(currentRow) : '';
    const currentContext = currentRow ? rowContextText(currentRow) : '';
    const currentSourceHash = currentRow?.sourceHash;
    setDraft((before) => {
      const current = withoutAgain(before);
      const row = asReadSince(currentRow, current.rows[String(index)]) ?? EMPTY_ROW;
      const isReopened = current.reopened.includes(index);
      const hadLegacyDraft = isReopened || holdsWork(row);
      const baseAnsweredAt =
        row.baseAnsweredAt !== undefined
          ? row.baseAnsweredAt
          : hadLegacyDraft
            ? null
            : prior;
      const baseAsk =
        row.baseAsk !== undefined
          ? row.baseAsk
          : hadLegacyDraft
            ? undefined
            : currentAsk || undefined;
      const baseContext =
        row.baseContext !== undefined
          ? row.baseContext
          : hadLegacyDraft
            ? undefined
            : currentContext;
      const baseSourceHash =
        row.baseSourceHash !== undefined
          ? row.baseSourceHash
          : hadLegacyDraft
            ? undefined
            : currentSourceHash;
      return {
        ...current,
        rows: {
          ...current.rows,
          [String(index)]: {
            ...row,
            ...words,
            baseAnsweredAt,
            ...(baseAsk !== undefined ? { baseAsk } : {}),
            ...(baseContext !== undefined ? { baseContext } : {}),
            ...(baseSourceHash !== undefined ? { baseSourceHash } : {}),
          },
        },
      };
    });
  }, []);

  /** The person's own answer to an item. */
  const setText = useCallback((index: number, text: string) => write(index, { text }), [write]);
  /** The agent's text for somebody, as the person changes it. Without one the agent's own counts again. */
  const setChanged = useCallback((index: number, changed: string | undefined) => write(index, { changed }), [write]);

  /** `keepAskChanged` keeps the mark the note already has, for text added to it by something other than the person's own editing. */
  const setNote = useCallback((note: string, opts?: { keepAskChanged?: boolean }) => {
    setDraft((current) => {
      const mark = opts?.keepAskChanged ? current.askChanged : undefined;
      return current.note === note && current.askChanged === mark ? current : withNote(current, note, mark);
    });
  }, []);

  const reopen = useCallback((index: number) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    const prior = currentRow ? rowRevision(currentRow) : null;
    const currentDefault = currentRow ? rowDefaultAction(currentRow) : '';
    const currentAsk = currentRow ? rowAskText(currentRow) : '';
    const currentContext = currentRow ? rowContextText(currentRow) : '';
    const currentSourceHash = currentRow?.sourceHash;
    setDraft((current) => {
      const existing = current.rows[String(index)];
      const hadLegacyDraft = current.reopened.includes(index) || holdsWork(existing);
      const baseAnsweredAt =
        existing?.baseAnsweredAt !== undefined
          ? existing.baseAnsweredAt
          : hadLegacyDraft
            ? null
            : prior;
      const baseDefaultAction =
        existing?.baseDefaultAction !== undefined
          ? existing.baseDefaultAction
          : hadLegacyDraft
            ? undefined
            : currentDefault;
      const baseAsk =
        existing?.baseAsk !== undefined
          ? existing.baseAsk
          : hadLegacyDraft
            ? undefined
            : currentAsk || undefined;
      const baseContext =
        existing?.baseContext !== undefined
          ? existing.baseContext
          : hadLegacyDraft
            ? undefined
            : currentContext;
      const baseSourceHash =
        existing?.baseSourceHash !== undefined
          ? existing.baseSourceHash
          : hadLegacyDraft
            ? undefined
            : currentSourceHash;
      const needsRowUpdate =
        existing?.baseAnsweredAt === undefined ||
        (baseDefaultAction !== undefined && existing.baseDefaultAction === undefined) ||
        (baseAsk !== undefined && existing.baseAsk === undefined) ||
        (baseContext !== undefined && existing.baseContext === undefined) ||
        (baseSourceHash !== undefined && existing.baseSourceHash === undefined);
      const nextRow: RowDraft = {
        ...EMPTY_ROW,
        ...existing,
        baseAnsweredAt,
        ...(baseDefaultAction !== undefined ? { baseDefaultAction } : {}),
        ...(baseAsk !== undefined ? { baseAsk } : {}),
        ...(baseContext !== undefined ? { baseContext } : {}),
        ...(baseSourceHash !== undefined ? { baseSourceHash } : {}),
      };
      const nextRows = !needsRowUpdate
        ? current.rows
        : {
            ...current.rows,
            [String(index)]: nextRow,
          };
      const nextReopened = current.reopened.includes(index)
        ? current.reopened
        : [...current.reopened, index];
      return { ...current, rows: nextRows, reopened: nextReopened };
    });
  }, []);

  const closeReopened = useCallback((index: number) => {
    setDraft((current) => {
      const rest = { ...current.rows };
      delete rest[String(index)];
      return { ...current, rows: rest, reopened: current.reopened.filter((n) => n !== index) };
    });
  }, []);

  const reviewLatest = useCallback((index: number) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    setDraft((current) => {
      if (!currentRow) {
        const rest = { ...current.rows };
        delete rest[String(index)];
        return { ...current, rows: rest, reopened: current.reopened.filter((n) => n !== index) };
      }
      return applyReviewLatestToDraft(currentRow, current);
    });
  }, []);

  /** Chooses the default of every row in `among` where one press can take it. */
  const selectSafe = useCallback((among: RowModel[] = rows) => {
    setDraft((current) => selectSafeDefaults(among, current));
  }, [rows]);

  /** `to` gets what stands in the box now, which can be more than what was last drawn. */
  const replaceDraft = useCallback((to: (current: DecisionDraft) => DecisionDraft) => setDraft(to), [setDraft]);
  /** Empties the box once a message set out. `sent` are the answers in it. */
  const clear = useCallback(
    (sent: readonly DecisionSelection[] = []) => setDraft((current) => withoutSent(current, sent, current.askMessageId)),
    [setDraft]
  );

  return {
    draft,
    rows,
    all,
    pending,
    staleRows,
    selections: built.selections,
    problems: built.problems,
    setChoice,
    setText,
    setChanged,
    setNote,
    reopen,
    closeReopened,
    reviewLatest,
    selectSafe,
    replaceDraft,
    clear,
    dirty: !isDraftEmpty(draft),
  };
}

export type DecisionDraftState = ReturnType<typeof useDecisionDraft>;
