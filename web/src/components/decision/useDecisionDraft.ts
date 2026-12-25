import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { askTextHash } from '@dusk/shared';
import { readCardDraft, subscribeDictatedDrafts, writeCardDraft } from '@/lib/draft-store';
import type { DecisionChoice, DecisionSelection } from '@/lib/api';
import { asksNothing } from '@/lib/card-request';
import type { InboxCard } from '@/lib/types';
import {
  applyReviewLatestToDraft,
  buildRowModels,
  buildSelections,
  chosenAs,
  draftStorageKey,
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
  type NotNow,
  type Press,
  withLinesFirst,
  withNote,
  withoutAgain,
  withoutSent,
  withOpenTexts,
  type RowDraft,
  type RowModel,
} from './logic';

/**
 * The words that an answer to a paired machine's card is for, as a hash. Null for every other card, for one whose agent
 * asks nothing now, and for a closed one, whose text arrives cut short.
 */
export const wordsAsked = (card: InboxCard | null): string | null =>
  card?.status === 'open' && card.metadata?.environment && !asksNothing(card) ? askTextHash(card) : null;

function readStored(card: InboxCard, question: string | null): DecisionDraft {
  const askMessageId = card.askMessageId ?? null;
  try {
    return parseStoredDraft(readCardDraft(draftStorageKey(card.id)), askMessageId, question);
  } catch {
    return emptyDraft(askMessageId);
  }
}

/** Whether something is typed or chosen for a card, open or not, that was not sent. */
export const hasDraft = (card: InboxCard): boolean => !isDraftEmpty(readStored(card, wordsAsked(card)));

/** Keeps what is typed for a card, for the next look at it. `items` and `question` are the ones it was typed for. */
export function writeStored(cardId: string, draft: DecisionDraft, items: InboxCard['items'], question: string | null = null): void {
  writeCardDraft(draftStorageKey(cardId), isDraftEmpty(draft) ? null : storedDraft(question ? { ...draft, question } : draft, items));
}

/**
 * The operator's work in progress on one card: a choice and an override text per item, the
 * composer's note, and which answered items were opened again. It is kept in session storage
 * under `ci.draft.<cardId>`, so moving through the queue and back loses nothing. When the agent
 * asks again its choices are thrown away, since they do not fit the new ask; everything typed is
 * kept as the note, marked `askChanged`, so the composer can say the ask changed.
 */
export function useDecisionDraft(card: InboxCard | null) {
  const cardId = card?.id ?? null;
  const askMessageId = card?.askMessageId ?? null;
  const question = useMemo(() => wordsAsked(card), [card]);
  const load = () => (card ? readStored(card, question) : emptyDraft(null));
  const [draft, setDraft] = useState<DecisionDraft>(load);
  // A different card, or a newer ask on the same card, or other words of it, loads its own draft.
  const identity = cardId ? `${cardId}|${askMessageId ?? ''}|${question ?? ''}` : null;
  const loadedFor = useRef<string | null>(identity);
  if (loadedFor.current !== identity) {
    loadedFor.current = identity;
    setDraft(load());
  }

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const itemsRef = useRef<InboxCard['items']>([]);
  itemsRef.current = card?.items ?? [];
  const askRef = useRef(askMessageId);
  askRef.current = askMessageId;
  const questionRef = useRef(question);
  questionRef.current = question;
  useLayoutEffect(() => {
    if (cardId) writeStored(cardId, draft, itemsRef.current, questionRef.current);
  }, [cardId, draft]);

  const rows: RowModel[] = useMemo(() => (card ? buildRowModels(card) : []), [card]);
  const rowsRef = useRef<RowModel[]>(rows);
  rowsRef.current = rows;
  const rowsBefore = useRef(rows);
  useLayoutEffect(() => {
    const before = rowsBefore.current;
    rowsBefore.current = rows;
    setDraft((current) => withOpenTexts(openedByWords(current, before, rows), rows));
  }, [rows]);
  useLayoutEffect(() => setDraft((current) => withLinesFirst(rows, current)), [rows, draft]);
  const shown = useRef(card);
  shown.current = card;
  // Words spoken at an earlier look at this card can arrive now. The next letter would write over them.
  useEffect(() => {
    if (!cardId) return;
    return subscribeDictatedDrafts((id) => {
      if (id === cardId && shown.current) setDraft(readStored(shown.current, questionRef.current));
    });
  }, [cardId]);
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
      const row = current.rows[String(index)] ?? EMPTY_ROW;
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
      const row = current.rows[String(index)] ?? EMPTY_ROW;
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

  const replaceDraft = useCallback(
    (nextDraft: DecisionDraft) => {
      setDraft(nextDraft);
      if (cardId) writeStored(cardId, nextDraft, itemsRef.current, questionRef.current);
    },
    [cardId]
  );

  /** Empties the box once a message set out. `sent` are the answers in it. */
  const clear = useCallback((sent: readonly DecisionSelection[] = []) => {
    // The answer that is through set out before the ask that the card may show by now.
    const left = withoutSent(draftRef.current, sent, askRef.current);
    setDraft(left);
    if (cardId) writeStored(cardId, left, itemsRef.current, questionRef.current);
  }, [cardId]);

  return {
    draft,
    rows,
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
