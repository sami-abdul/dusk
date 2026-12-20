import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readCardDraft, writeCardDraft } from '@/lib/draft-store';
import type { DecisionChoice } from '@/lib/api';
import type { InboxCard } from '@/lib/types';
import {
  applyReviewLatestToDraft,
  buildRowModels,
  buildSelections,
  draftStorageKey,
  EMPTY_ROW,
  emptyDraft,
  isDraftEmpty,
  isRowDraftStale,
  parseStoredDraft,
  pendingRows,
  rowDefaultAction,
  rowRevision,
  selectSafeDefaults,
  type DecisionDraft,
  type RowDraft,
  type RowModel,
} from './logic';

function readStored(cardId: string, askMessageId: string | null): DecisionDraft {
  try {
    return parseStoredDraft(readCardDraft(draftStorageKey(cardId)), askMessageId);
  } catch {
    return emptyDraft(askMessageId);
  }
}

function writeStored(cardId: string, draft: DecisionDraft): void {
  writeCardDraft(draftStorageKey(cardId), isDraftEmpty(draft) ? null : JSON.stringify(draft));
}

/**
 * The operator's work in progress on one card: a choice and an override text per item, the
 * composer's note, and which answered items were opened again. It is kept in session storage
 * under `ci.draft.<cardId>`, so moving through the queue and back loses nothing, and it is
 * thrown away when the agent asks again: an answer to the old ask does not fit the new one.
 */
export function useDecisionDraft(card: InboxCard | null) {
  const cardId = card?.id ?? null;
  const askMessageId = card?.askMessageId ?? null;
  const [draft, setDraft] = useState<DecisionDraft>(() => (cardId ? readStored(cardId, askMessageId) : emptyDraft(null)));
  const loadedFor = useRef<string | null>(cardId ? `${cardId}|${askMessageId ?? ''}` : null);

  // A different card, or a newer ask on the same card, loads its own draft.
  const identity = cardId ? `${cardId}|${askMessageId ?? ''}` : null;
  if (loadedFor.current !== identity) {
    loadedFor.current = identity;
    setDraft(cardId ? readStored(cardId, askMessageId) : emptyDraft(null));
  }

  useLayoutEffect(() => {
    if (cardId) writeStored(cardId, draft);
  }, [cardId, draft]);

  const rows: RowModel[] = useMemo(() => (card ? buildRowModels(card) : []), [card]);
  const rowsRef = useRef<RowModel[]>(rows);
  rowsRef.current = rows;
  const pending = useMemo(() => pendingRows(rows, draft), [rows, draft]);
  const built = useMemo(() => buildSelections(rows, draft), [rows, draft]);
  const staleRows = useMemo(
    () =>
      rows.filter((row) =>
        isRowDraftStale(row, draft.rows[String(row.index)], draft.reopened.includes(row.index))
      ),
    [rows, draft]
  );

  const setChoice = useCallback((index: number, choice: DecisionChoice | null) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    const prior = currentRow ? rowRevision(currentRow) : null;
    const currentDefault = currentRow ? rowDefaultAction(currentRow) : '';
    setDraft((current) => {
      const row = current.rows[String(index)] ?? EMPTY_ROW;
      // Picking the chosen option again clears it.
      const next = row.choice === choice ? null : choice;
      const isReopened = current.reopened.includes(index);
      if (next === null && row.text.trim() === '' && !isReopened) {
        const rest = { ...current.rows };
        delete rest[String(index)];
        return { ...current, rows: rest };
      }
      const hadLegacyDraft =
        isReopened || row.choice !== null || row.text.trim().length > 0;
      const baseAnsweredAt =
        row.baseAnsweredAt !== undefined
          ? row.baseAnsweredAt
          : hadLegacyDraft
            ? null
            : prior;
      const nextRow: RowDraft = {
        choice: next,
        text: row.text,
        baseAnsweredAt,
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

  const setText = useCallback((index: number, text: string) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    const prior = currentRow ? rowRevision(currentRow) : null;
    setDraft((current) => {
      const row = current.rows[String(index)] ?? EMPTY_ROW;
      const isReopened = current.reopened.includes(index);
      const hadLegacyDraft =
        isReopened || row.choice !== null || row.text.trim().length > 0;
      const baseAnsweredAt =
        row.baseAnsweredAt !== undefined
          ? row.baseAnsweredAt
          : hadLegacyDraft
            ? null
            : prior;
      return {
        ...current,
        rows: {
          ...current.rows,
          [String(index)]: { ...row, text, baseAnsweredAt },
        },
      };
    });
  }, []);

  const setNote = useCallback((note: string) => {
    setDraft((current) => (current.note === note ? current : { ...current, note }));
  }, []);

  const reopen = useCallback((index: number) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    const prior = currentRow ? rowRevision(currentRow) : null;
    const currentDefault = currentRow ? rowDefaultAction(currentRow) : '';
    setDraft((current) => {
      const existing = current.rows[String(index)];
      const hadLegacyDraft =
        current.reopened.includes(index) ||
        Boolean(existing && (existing.choice !== null || existing.text.trim().length > 0));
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
      const needsRowUpdate =
        existing?.baseAnsweredAt === undefined ||
        (baseDefaultAction !== undefined && existing.baseDefaultAction === undefined);
      const nextRow: RowDraft = {
        choice: existing?.choice ?? null,
        text: existing?.text ?? '',
        baseAnsweredAt,
        ...(baseDefaultAction !== undefined ? { baseDefaultAction } : {}),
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

  const selectSafe = useCallback(() => {
    setDraft((current) => selectSafeDefaults(rows, current));
  }, [rows]);

  const replaceDraft = useCallback(
    (nextDraft: DecisionDraft) => {
      setDraft(nextDraft);
      if (cardId) writeStored(cardId, nextDraft);
    },
    [cardId]
  );

  const clear = useCallback(() => {
    const empty = emptyDraft(askMessageId);
    setDraft(empty);
    if (cardId) writeStored(cardId, empty);
  }, [cardId, askMessageId]);

  return {
    draft,
    rows,
    pending,
    staleRows,
    selections: built.selections,
    problems: built.problems,
    setChoice,
    setText,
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
