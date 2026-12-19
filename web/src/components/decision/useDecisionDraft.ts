import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DecisionChoice } from '@/lib/api';
import type { InboxCard } from '@/lib/types';
import {
  buildRowModels,
  buildSelections,
  draftStorageKey,
  EMPTY_ROW,
  emptyDraft,
  isDraftEmpty,
  parseStoredDraft,
  pendingRows,
  selectSafeDefaults,
  type DecisionDraft,
  type RowModel,
} from './logic';

function readStored(cardId: string, askMessageId: string | null): DecisionDraft {
  try {
    return parseStoredDraft(window.sessionStorage.getItem(draftStorageKey(cardId)), askMessageId);
  } catch {
    return emptyDraft(askMessageId);
  }
}

function writeStored(cardId: string, draft: DecisionDraft): void {
  try {
    if (isDraftEmpty(draft)) window.sessionStorage.removeItem(draftStorageKey(cardId));
    else window.sessionStorage.setItem(draftStorageKey(cardId), JSON.stringify(draft));
  } catch {
    // Storage full or blocked: the draft still lives in memory for this view.
  }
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

  useEffect(() => {
    if (cardId) writeStored(cardId, draft);
  }, [cardId, draft]);

  const rows: RowModel[] = useMemo(() => (card ? buildRowModels(card) : []), [card]);
  const pending = useMemo(() => pendingRows(rows, draft), [rows, draft]);
  const built = useMemo(() => buildSelections(rows, draft), [rows, draft]);

  const setChoice = useCallback((index: number, choice: DecisionChoice | null) => {
    setDraft((current) => {
      const row = current.rows[String(index)] ?? EMPTY_ROW;
      // Picking the chosen option again clears it.
      const next = row.choice === choice ? null : choice;
      return { ...current, rows: { ...current.rows, [String(index)]: { ...row, choice: next } } };
    });
  }, []);

  const setText = useCallback((index: number, text: string) => {
    setDraft((current) => {
      const row = current.rows[String(index)] ?? EMPTY_ROW;
      return { ...current, rows: { ...current.rows, [String(index)]: { ...row, text } } };
    });
  }, []);

  const setNote = useCallback((note: string) => {
    setDraft((current) => (current.note === note ? current : { ...current, note }));
  }, []);

  const reopen = useCallback((index: number) => {
    setDraft((current) =>
      current.reopened.includes(index) ? current : { ...current, reopened: [...current.reopened, index] }
    );
  }, []);

  const closeReopened = useCallback((index: number) => {
    setDraft((current) => {
      const rest = { ...current.rows };
      delete rest[String(index)];
      return { ...current, rows: rest, reopened: current.reopened.filter((n) => n !== index) };
    });
  }, []);

  const selectSafe = useCallback(() => {
    setDraft((current) => selectSafeDefaults(rows, current));
  }, [rows]);

  const clear = useCallback(() => {
    const empty = emptyDraft(askMessageId);
    setDraft(empty);
    if (cardId) writeStored(cardId, empty);
  }, [cardId, askMessageId]);

  return {
    draft,
    rows,
    pending,
    selections: built.selections,
    problems: built.problems,
    setChoice,
    setText,
    setNote,
    reopen,
    closeReopened,
    selectSafe,
    clear,
    dirty: !isDraftEmpty(draft),
  };
}

export type DecisionDraftState = ReturnType<typeof useDecisionDraft>;
