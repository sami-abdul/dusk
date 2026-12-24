import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { askTextHash } from '@dusk/shared';
import { getNativeUserInputQuestionsHash, readCardDraft, subscribeDictatedDrafts, writeCardDraft } from '@/lib/draft-store';
import type { DecisionChoice, DecisionSelection } from '@/lib/api';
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
  rowAskText,
  rowContextText,
  rowDefaultAction,
  rowRevision,
  selectSafeDefaults,
  settledByWords,
  storedDraft,
  type AskChangedMark,
  type DecisionDraft,
  withNote,
  withoutAgain,
  type RowDraft,
  type RowModel,
} from './logic';

/**
 * The words that an answer to a paired machine's card is for, as a hash. Null for every other card, and for a
 * closed one, whose text arrives cut short.
 */
export const questionOf = (card: InboxCard | null): string | null =>
  card?.status === 'open' && card.metadata?.environment ? askTextHash(card) : null;

function readStored(card: InboxCard, question: string | null): DecisionDraft {
  const askMessageId = card.askMessageId ?? null;
  const questionsHash = getNativeUserInputQuestionsHash(card);
  try {
    const raw = readCardDraft(draftStorageKey(card.id));
    const draft = parseStoredDraft(raw, askMessageId, question);
    // Text moved to a newer ask in this read is checked against the question shown with that ask,
    // so a later change of question under the same ask still blocks the send.
    if (draft.askChanged && questionsHash && draft.baseQuestionsHash === undefined) {
      const storedAsk = raw ? ((JSON.parse(raw) as { askMessageId?: string | null } | null)?.askMessageId ?? null) : askMessageId;
      if (storedAsk !== askMessageId) draft.baseQuestionsHash = questionsHash;
    }
    return draft;
  } catch {
    return emptyDraft(askMessageId);
  }
}

/** Whether something is typed or chosen for a card, open or not, that was not sent. */
export const hasDraft = (card: InboxCard): boolean => !isDraftEmpty(readStored(card, questionOf(card)));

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
  const question = useMemo(() => questionOf(card), [card]);
  const load = () => (card ? readStored(card, question) : emptyDraft(null));
  const [draft, setDraft] = useState<DecisionDraft>(load);
  // A different card, or a newer ask on the same card, or other words of it, loads its own draft.
  const identity = cardId ? `${cardId}|${askMessageId ?? ''}|${question ?? ''}` : null;
  const loadedFor = useRef<string | null>(identity);
  if (loadedFor.current !== identity) {
    loadedFor.current = identity;
    setDraft(load());
  }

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
  const currentQuestionsHash = useMemo(() => getNativeUserInputQuestionsHash(card), [card]);
  const currentQuestionsHashRef = useRef<string | null>(currentQuestionsHash);
  currentQuestionsHashRef.current = currentQuestionsHash;
  const shown = useRef(card);
  shown.current = card;
  // Words spoken at an earlier look at this card can arrive now. The next letter would write over them.
  useEffect(() => {
    if (!cardId) return;
    return subscribeDictatedDrafts((id) => {
      if (id === cardId && shown.current) setDraft(readStored(shown.current, questionRef.current));
    });
  }, [cardId]);
  const nativeQuestionStale = Boolean(
    currentQuestionsHash &&
      draft.note.trim().length > 0 &&
      draft.baseQuestionsHash !== currentQuestionsHash
  );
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
    const currentDefault = currentRow ? rowDefaultAction(currentRow, choice) : '';
    const currentAsk = currentRow ? rowAskText(currentRow) : '';
    const currentContext = currentRow ? rowContextText(currentRow) : '';
    setDraft((before) => {
      const current = withoutAgain(before);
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
      const nextRow: RowDraft = {
        choice: next,
        text: row.text,
        baseAnsweredAt,
        ...(baseAsk !== undefined ? { baseAsk } : {}),
        ...(baseContext !== undefined ? { baseContext } : {}),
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
    const currentAsk = currentRow ? rowAskText(currentRow) : '';
    const currentContext = currentRow ? rowContextText(currentRow) : '';
    setDraft((before) => {
      const current = withoutAgain(before);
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
      return {
        ...current,
        rows: {
          ...current.rows,
          [String(index)]: {
            ...row,
            text,
            baseAnsweredAt,
            ...(baseAsk !== undefined ? { baseAsk } : {}),
            ...(baseContext !== undefined ? { baseContext } : {}),
          },
        },
      };
    });
  }, []);

  /**
   * `askChanged` marks text put back under a newer ask. `keepAskChanged` keeps the mark the note
   * already has, for text added to it by something other than the person's own editing.
   */
  const setNote = useCallback((note: string, opts?: { baseQuestionsHash?: string | null; askChanged?: AskChangedMark; keepAskChanged?: boolean }) => {
    const liveQuestionsHash = currentQuestionsHashRef.current;
    setDraft((current) => {
      const nextHash =
        note.trim() === ''
          ? undefined
          : opts && opts.baseQuestionsHash !== undefined
            ? opts.baseQuestionsHash
            : (liveQuestionsHash ?? undefined);
      const mark = opts?.keepAskChanged ? current.askChanged : opts?.askChanged;
      if (current.note === note && current.baseQuestionsHash === nextHash && current.askChanged === mark) return current;
      return withNote(current, note, nextHash, mark);
    });
  }, []);

  const acknowledgeNativeQuestion = useCallback(() => {
    const liveQuestionsHash = currentQuestionsHashRef.current;
    if (!liveQuestionsHash) return;
    setDraft((current) => {
      if (current.baseQuestionsHash === liveQuestionsHash) return current;
      return { ...current, baseQuestionsHash: liveQuestionsHash };
    });
  }, []);

  /**
   * Restores queued or failed decision selections back into the draft for editing WITHOUT
   * silently overwriting each item's original `baseDefaultAction` with a newer proposal.
   */
  const restoreSelections = useCallback(
    (
      selectionsToRestore: DecisionSelection[],
      opts?: { replaceExisting?: boolean; baseDefaults?: Record<string, string> }
    ) => {
      const currentRows = rowsRef.current;
      setDraft((current) => {
        const nextRows: Record<string, RowDraft> = opts?.replaceExisting ? {} : { ...current.rows };
        const nextReopened = opts?.replaceExisting ? [] : current.reopened.slice();
        for (const sel of selectionsToRestore) {
          const rowModel = currentRows.find((r) => r.index === sel.index);
          if (rowModel?.answered && !settledByWords(rowModel)) continue;
          if (
            sel.choice !== 'default' &&
            sel.choice !== 'approve' &&
            sel.choice !== 'override' &&
            sel.choice !== 'hold' &&
            sel.choice !== 'done'
          ) {
            continue;
          }
          const priorRevision = rowModel ? rowRevision(rowModel) : null;
          const baseAnsweredAt =
            sel.expectedPriorAnsweredAt !== undefined
              ? sel.expectedPriorAnsweredAt
              : priorRevision;
          const restored: RowDraft = {
            choice: sel.choice,
            text:
              sel.choice === 'override' && typeof sel.overrideText === 'string'
                ? sel.overrideText
                : '',
            baseAnsweredAt,
            ...(sel.expectedAsk !== undefined ? { baseAsk: sel.expectedAsk } : {}),
            ...(typeof sel.expectedContext === 'string' ? { baseContext: sel.expectedContext } : {}),
          };
          if (sel.choice === 'approve' || sel.choice === 'default') {
            const explicitBase = opts?.baseDefaults?.[String(sel.index)];
            const baseDefault =
              explicitBase !== undefined
                ? explicitBase
                : sel.awaitOperator
                  ? (rowModel ? rowDefaultAction(rowModel, sel.choice) : undefined)
                  : sel.expectedDefaultAction;
            if (baseDefault !== undefined) {
              restored.baseDefaultAction = baseDefault;
            }
          }
          nextRows[String(sel.index)] = restored;
        }
        return {
          ...current,
          rows: nextRows,
          reopened: nextReopened,
        };
      });
    },
    []
  );

  const reopen = useCallback((index: number) => {
    const currentRow = rowsRef.current.find((r) => r.index === index);
    const prior = currentRow ? rowRevision(currentRow) : null;
    const currentDefault = currentRow ? rowDefaultAction(currentRow) : '';
    const currentAsk = currentRow ? rowAskText(currentRow) : '';
    const currentContext = currentRow ? rowContextText(currentRow) : '';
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
      const needsRowUpdate =
        existing?.baseAnsweredAt === undefined ||
        (baseDefaultAction !== undefined && existing.baseDefaultAction === undefined) ||
        (baseAsk !== undefined && existing.baseAsk === undefined) ||
        (baseContext !== undefined && existing.baseContext === undefined);
      const nextRow: RowDraft = {
        choice: existing?.choice ?? null,
        text: existing?.text ?? '',
        baseAnsweredAt,
        ...(baseDefaultAction !== undefined ? { baseDefaultAction } : {}),
        ...(baseAsk !== undefined ? { baseAsk } : {}),
        ...(baseContext !== undefined ? { baseContext } : {}),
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
      if (cardId) writeStored(cardId, nextDraft, itemsRef.current, questionRef.current);
    },
    [cardId]
  );

  const clear = useCallback(() => {
    // The answer that is through set out before the ask that the card may show by now.
    const empty = emptyDraft(askRef.current);
    setDraft(empty);
    if (cardId) writeStored(cardId, empty, []);
  }, [cardId]);

  return {
    draft,
    rows,
    pending,
    staleRows,
    currentQuestionsHash,
    nativeQuestionStale,
    selections: built.selections,
    problems: built.problems,
    setChoice,
    setText,
    setNote,
    acknowledgeNativeQuestion,
    restoreSelections,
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
