import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { askAnswered, quotedAsk, REPLY_MAX_CHARS, withReplyContext } from '@dusk/shared';
import { groupOf } from '@dusk/shared/groups';
import {
  hasMultipleDecisionAsksInPlay,
  previewReply,
  rowDraftStaleReason,
} from '@/components/decision/logic';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import type { CameAs } from '@/components/inbox/card-actions';
import { api, type DecisionSelection } from '@/lib/api';
import { asksNothing } from '@/lib/card-request';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { useWordsToCome } from '@/lib/dictation';
import {
  carryStaged,
  fileKey,
  getStagedCardAttachments,
  remainingReminders,
  setStagedCardAttachments,
  subscribeStagedCards,
  updateStagedUpload,
  type StagedCardAttachments,
  type UploadState,
} from '@/lib/draft-store';
import type { Source } from '@/lib/environments-api';
import { isFinishedCard } from '@/lib/finished-card';
import { omit } from '@/lib/omit';
import { askOf } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { allOf, placeKey, type CardPart, type CardRow } from '@/lib/urgency';
import { FILES_ONLY_MESSAGE } from './reply-matching';
import { whatChanged, type AskChange } from './AskChangedLine';
import type { Composed } from './useOutbox';

/** What the uploads endpoint takes, in the form the composer's file picker and drop zone read. */
export const COMPOSER_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,application/pdf,.csv,.tsv,.txt,.md,.html';
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 8;
/** The longest note beside answers. A plain reply can be as long as `REPLY_MAX_CHARS`. */
export const MAX_REPLY_CHARS = 8_000;
/** An ask that changed under the person's hands has to stand for this long before anything goes out for it. */
export const LOOK_MS = 1_500;
const ACCEPTED_EXTENSIONS = /\.(png|jpe?g|webp|gif|pdf|csv|tsv|txt|md|html)$/i;

/** Why nothing that is typed can go out now, and what to do about it. */
export interface SendProblem {
  title: string;
  description: string;
}

const NO_THREAD: SendProblem = {
  title: 'No T3 thread is linked to this card', description: 'No agent waits for an answer here. What you typed is kept.',
};

export { fileKey, type UploadState } from '@/lib/draft-store';

export function isAcceptedFile(file: File): boolean {
  return ACCEPTED_EXTENSIONS.test(file.name);
}

const sentHistoryByScope = new Map<string, string[]>();

export function sentHistoryScopeKey(card: Pick<InboxCard, 'workspace' | 'threadId' | 'id'>): string {
  return `${card.workspace}::${card.threadId ?? card.id}`;
}

export function getScopedSentHistory(scopeKey: string): string[] {
  return (sentHistoryByScope.get(scopeKey) ?? []).slice();
}

export function rememberSentForScope(scopeKey: string, text: string): void {
  const value = text.trim();
  if (!value) return;
  const list = sentHistoryByScope.get(scopeKey) ?? [];
  const at = list.indexOf(value);
  if (at !== -1) list.splice(at, 1);
  list.push(value);
  if (list.length > 30) list.shift();
  sentHistoryByScope.set(scopeKey, list);
}

export function clearAllSentHistory(): void {
  sentHistoryByScope.clear();
}

interface UseCardReplyArgs {
  card: InboxCard;
  /** The card as its questions show it, with those of the open row. They hold what a plan read back while somebody is at them. */
  shown?: CardRow;
  decision: DecisionDraftState;
  /** Takes over what the person sends, so the box is free for the next message. */
  send: (message: Composed) => void;
  includeAskContext?: boolean;
  /** Open sibling card summaries/asks in the same thread for disambiguating `[Re: ...]` headers. */
  siblingAskSummaries?: readonly string[];
  /** The agents know lanes. Where they do not, a lane kept from before stays behind. */
  lanes?: boolean;
  /** Set when the card came on the screen by itself. Read once, when the box is first drawn. */
  came?: CameAs | null;
  /** What keeps words from going out, on a card that no thread waits behind. */
  problem?: SendProblem | null;
  /** Whether the place or the plan of the agent that the words start changed by itself just now. */
  startIsNews?: () => boolean;
}

/**
 * Everything that leaves the detail pane goes through here: one `submit` shared by the decision
 * panel's Send button, Enter in the composer and Cmd+Enter from anywhere. It checks what is in the
 * box and hands it over as one message, which `useOutbox` keeps until T3 has it.
 */
export function useCardReply({
  card,
  shown = card,
  decision,
  send,
  includeAskContext = false,
  siblingAskSummaries = [],
  lanes = false,
  came = null,
  problem = card.threadId ? null : NO_THREAD,
  startIsNews,
}: UseCardReplyArgs) {
  const askId = card.askMessageId ?? null;
  const ask = useMemo(() => askOf(card), [card]);
  const cardGroup = groupOf(card);
  const partKey = JSON.stringify(shown.part ?? null);
  const part = useMemo(() => (JSON.parse(partKey) as CardPart | null) ?? undefined, [partKey]);
  /** Where the person speaks. It stays while the row is open, also when its questions become others meanwhile. */
  const spot = useRef({ cardId: card.id, place: placeKey(card.id, part?.first) });
  if (spot.current.cardId !== card.id) spot.current = { cardId: card.id, place: placeKey(card.id, part?.first) };
  const { place } = spot.current;
  const count = shown.items.length;
  const partBefore = useRef({ cardId: card.id, part, count });
  /** When the open row got or lost a question. */
  const rowChangedAt = useRef(-Infinity);
  useLayoutEffect(() => {
    const before = partBefore.current;
    partBefore.current = { cardId: card.id, part, count };
    if (before.cardId !== card.id || before.part === part) return;
    rowChangedAt.current = performance.now();
    carryStaged(card.id, before.part ?? allOf(before.count), part);
  }, [card.id, part, count]);
  const stage = useCallback((next: StagedCardAttachments | null) => setStagedCardAttachments(card.id, next, part), [card.id, part]);
  const readStaged = useCallback(() => getStagedCardAttachments(card.id, part), [card.id, part]);
  // Uploads can finish while another card is open or after this one has remounted.
  const staged = useSyncExternalStore(subscribeStagedCards, readStaged, readStaged);
  const { files = [], uploads = {}, missing = [] } = staged ?? {};
  const lane = lanes ? (staged?.lane ?? null) : null;
  const historyScopeKey = sentHistoryScopeKey(card);
  const [history, setHistory] = useState<string[]>(() => getScopedSentHistory(historyScopeKey));
  const toastLink = useMemo(() => cardToastRef(card), [card]);
  /** Whether something went out that this drawing of the box does not know of yet. */
  const pressed = useRef(false);
  useLayoutEffect(() => { pressed.current = false; });
  const controllers = useRef(new Map<string, AbortController>());

  const setLane = useCallback(
    (next: 'min' | 'max' | null) => {
      const kept = readStaged();
      stage({
        files: [], uploads: {}, ...kept, lane: next, group: cardGroup,
        // Files for an earlier ask are still to be looked at.
        ask: kept?.files.length ? kept.ask : ask,
        ...(!kept?.files.length && { chosenFor: undefined }),
      });
    },
    [stage, ask, cardGroup, readStaged]
  );

  const dismissMissingFiles = useCallback(() => {
    const current = readStaged();
    if (current) stage({ ...current, missing: [], group: cardGroup ?? current.group });
  }, [stage, cardGroup, readStaged]);

  // An upload goes on while another card is open, so its file is there when the person comes back.
  const upload = useCallback(
    (file: File) => {
      const key = fileKey(file);
      const controller = new AbortController();
      controllers.current.get(key)?.abort();
      controllers.current.set(key, controller);
      const update = (state: UploadState) => {
        if (!controller.signal.aborted) updateStagedUpload(file, state);
      };
      update({ status: 'uploading' });
      api.uploadFile(file, controller.signal)
        .then((res) => update({ status: 'ready', path: res.path }))
        .catch((err: unknown) => {
          const message = err instanceof Error && err.message ? err.message : 'Upload failed';
          update({ status: 'error', message });
        })
        .finally(() => {
          if (controllers.current.get(key) === controller) controllers.current.delete(key);
        });
    },
    []
  );

  /**
   * The composer's file list changed: start what is new, drop what was removed, notify on any omission. `forAsk` is
   * the one they are for, if not the one the card has now.
   */
  const setFiles = useCallback(
    (next: File[], forAsk = ask) => {
      const accepted: File[] = [];
      const unsupported: string[] = [];
      const tooLarge: string[] = [];
      let overflowCount = 0;

      for (const file of next) {
        if (!isAcceptedFile(file)) {
          unsupported.push(file.name);
        } else if (file.size > MAX_UPLOAD_BYTES) {
          tooLarge.push(file.name);
        } else if (accepted.length >= MAX_UPLOAD_FILES) {
          overflowCount += 1;
        } else {
          accepted.push(file);
        }
      }

      const warnings: string[] = [];
      if (unsupported.length > 0) {
        warnings.push(
          unsupported.length === 1
            ? `${unsupported[0]} is not a supported file type.`
            : `${unsupported.length} unsupported files skipped (${unsupported.slice(0, 2).join(', ')}).`
        );
      }
      if (tooLarge.length > 0) {
        warnings.push(
          tooLarge.length === 1
            ? `${tooLarge[0]} is over 15 MB.`
            : `${tooLarge.length} files are over 15 MB.`
        );
      }
      if (overflowCount > 0) {
        warnings.push(
          `Up to ${MAX_UPLOAD_FILES} files can be attached at once (${overflowCount} omitted).`
        );
      }
      if (warnings.length > 0) {
        cardToast.warning('Some files were not attached', {
          ...toastLink,
          description: warnings.join(' '),
        });
      }

      const previous = readStaged();
      const current = previous?.files ?? [];
      const before = new Set(current.map(fileKey));
      const after = new Set(accepted.map(fileKey));
      for (const file of current) {
        const key = fileKey(file);
        if (after.has(key)) continue;
        controllers.current.get(key)?.abort();
        controllers.current.delete(key);
      }
      const keptUploads: Record<string, UploadState> = {};
      for (const key of after) {
        if (previous?.uploads[key]) keptUploads[key] = previous.uploads[key];
      }
      const added = accepted.filter((file) => !before.has(fileKey(file)));
      stage({
        ask: forAsk,
        files: accepted,
        uploads: keptUploads,
        lane: previous?.lane ?? null,
        missing: remainingReminders(previous?.missing ?? [], added),
        group: cardGroup,
      });
      for (const file of accepted) {
        if (!keptUploads[fileKey(file)]) upload(file);
      }
    },
    [upload, readStaged, stage, ask, cardGroup, toastLink]
  );

  const addFiles = useCallback(
    (incoming: File[], forAsk = ask) => {
      if (incoming.length === 0) return;
      const current = readStaged()?.files ?? [];
      const have = new Set(current.map(fileKey));
      const fresh = incoming.filter((file) => !have.has(fileKey(file)));
      if (fresh.length > 0) setFiles([...current, ...fresh], forAsk);
    },
    [readStaged, setFiles, ask]
  );

  const uploadingCount = files.filter((file) => uploads[fileKey(file)]?.status !== 'ready' && uploads[fileKey(file)]?.status !== 'error').length;
  const failedFiles = files.filter((file) => uploads[fileKey(file)]?.status === 'error');
  const readyPaths = useMemo(
    () =>
      files
        .map((file) => uploads[fileKey(file)])
        .filter((state): state is { status: 'ready'; path: string } => state?.status === 'ready')
        .map((state) => state.path),
    [files, uploads]
  );

  const note = decision.draft.note;
  const hasNote = note.trim().length > 0;
  /** What the person dictates here comes into the box in a moment, and belongs to what they send. */
  const speaks = useWordsToCome(place);
  const open = card.status === 'open';
  /** The longest message that can go out. A note beside answers has less room. */
  const maxCharsWith = (answers: number) => (answers === 0 ? REPLY_MAX_CHARS : MAX_REPLY_CHARS);
  const maxChars = maxCharsWith(decision.selections.length);

  // The agent can ask something else on this card in the moment before a press. That press was for what stood here before, so
  // the time runs from when the new questions came into view.
  const words = (shown.metadata?.environment as Partial<Source> | undefined)?.textHash ?? shown.body;
  // The day of an item is no question. The person's own words can move it, and Undo moves it back.
  const asks = useMemo(
    () => JSON.stringify([shown.askMessageId ?? null, words, shown.items.map((item) => omit(item, ['needed', 'deadlineAt', 'deadlinePkt']))]),
    [shown.askMessageId, words, shown.items]
  );
  // A closed card has its text cut short, so only an open one is compared. A card that came by itself stands where
  // another one stood until now.
  const onScreen = useRef({ cardId: open ? card.id : null, asks, since: came ? performance.now() : -Infinity, isOther: came === 'instead' });
  useLayoutEffect(() => {
    const before = onScreen.current;
    if (!open || (before.cardId === card.id && before.asks === asks)) return;
    onScreen.current = { cardId: card.id, asks, since: before.cardId === card.id ? performance.now() : -Infinity, isOther: false };
  }, [open, card.id, asks]);

  /** The message as the agent gets it. */
  const messageWith = useCallback(
    (selections: DecisionSelection[], note: string, attachments: string[]) => {
      // Words on one row of several are about its questions, and the server names the first of them.
      const about = selections.length > 0 || decision.rows.length === decision.all.length ? selections
        : (decision.pending.length > 0 ? decision.pending : decision.rows);
      const places = about.map(({ index }) => index);
      const first = places.length > 0 ? Math.min(...places) : -1;
      const words = previewReply(decision.all, selections, { note, lane, attachments });
      const needed = includeAskContext || (Boolean(card.threadId) && hasMultipleDecisionAsksInPlay(decision.all, selections));
      return needed ? withReplyContext(
        askAnswered(shown, places), words, true, [...siblingAskSummaries, ...(shown.items ?? []).filter((_, index) => index !== first).map(quotedAsk)]
      ) : words;
    },
    [shown, card.threadId, decision.all, decision.rows, decision.pending, lane, includeAskContext, siblingAskSummaries]
  );

  /** What goes out if the person sends now, for the live preview. */
  const previewText = useMemo(
    () =>
      messageWith(
        decision.selections,
        note,
        files.map((file) => {
          const state = uploads[fileKey(file)];
          return state?.status === 'ready' ? state.path : file.name;
        })
      ),
    [messageWith, decision.selections, note, files, uploads]
  );

  const isForElsewhere = staged?.ask !== ask || Boolean(part && staged?.chosenFor?.some((index) => !part.shows.includes(index)));
  /** Which line the composer shows above what needs a look before it goes out, if any. */
  const askChangedLine: AskChange | null =
    (decision.dirty ? decision.draft.askChanged : undefined) ?? (files.length > 0 && isForElsewhere ? 'files' : null);

  /**
   * Send what the operator has prepared. With `only`, send exactly those answers (the "Approve all
   * defaults" button) together with the note and files. Returns whether it went out.
   */
  const submit = (only?: DecisionSelection[]): boolean => {
    if (!open) return false;
    const isNew = (since: number) => performance.now() - since < LOOK_MS;
    // A row that lost a question marks what was written for it. A press right then was for what the row had before.
    if (isNew(onScreen.current.since) || (askChangedLine && isNew(rowChangedAt.current))) {
      if (onScreen.current.isOther && isNew(onScreen.current.since)) {
        cardToast.warning('This is another card now', {
          ...toastLink, description: 'Nothing was sent. Look at what it asks now.',
        });
      } else {
        const finished = isFinishedCard(card.id);
        const [title, look] = asksNothing(card) ? ['The card changed', 'what it shows now'] : [whatChanged(finished), finished ? 'that first' : 'what it asks now'];
        cardToast.warning(title, { ...toastLink, description: `Nothing was sent. Look at ${look}.` });
      }
      return false;
    }
    const selections = only ?? decision.selections;
    const text = note.trim();
    if (selections.length === 0 && problem) {
      cardToast.error(problem.title, { ...toastLink, description: problem.description });
      return false;
    }
    if (startIsNews?.()) {
      cardToast.warning('The place or the plan changed', { ...toastLink, description: 'Nothing was sent. Look at where the agent starts now, and with which plan.' });
      return false;
    }
    if (decision.staleRows.length > 0) {
      const reasons = decision.staleRows.map((row) =>
        rowDraftStaleReason(
          row,
          decision.draft.rows[String(row.index)],
          decision.draft.reopened.includes(row.index)
        )
      );
      const allDefaultChanged = reasons.every((r) => r === 'default_changed');
      const allAskChanged = reasons.every((r) => r === 'ask_changed');
      cardToast.warning(
        allDefaultChanged
          ? 'The default changed'
          : allAskChanged
            ? 'The question changed'
            : 'A question was answered or changed meanwhile',
        { ...toastLink, description: 'Nothing was sent. Press Review latest on the marked question, then send.' }
      );
      return false;
    }
    if (!only && decision.problems.length > 0) {
      cardToast.warning(decision.problems[0].message, toastLink);
      return false;
    }
    if (speaks) {
      cardToast.warning('Your recording is not text yet', {
        ...toastLink,
        description: 'Nothing was sent. Wait for its words or discard it, then send again.',
      });
      return false;
    }
    if (missing.length > 0) {
      cardToast.warning('Reattach or remove the missing files before sending.', toastLink);
      return false;
    }
    // Those of an earlier ask can have joined the ones that were here.
    if (files.length > MAX_UPLOAD_FILES) {
      cardToast.warning('Too many files for one reply', { ...toastLink, description: `Up to ${MAX_UPLOAD_FILES} go out at once. Remove some first.` });
      return false;
    }
    if (uploadingCount > 0) {
      cardToast.warning('Files are still uploading', { ...toastLink, description: 'Send again in a moment.' });
      return false;
    }
    if (failedFiles.length > 0) {
      cardToast.warning('A file did not upload', {
        ...toastLink,
        description: 'Remove it or attach it again before sending.',
      });
      return false;
    }
    const limit = maxCharsWith(selections.length);
    if (text.length > limit) {
      cardToast.warning('Message is too long', {
        ...toastLink,
        description: `Shorten your message to ${limit.toLocaleString()} characters or fewer (currently ${text.length.toLocaleString()}).`,
      });
      return false;
    }
    if (selections.length === 0 && !text && readyPaths.length === 0) return false;

    // A second press before the box is empty again is no second message.
    if (pressed.current) return true;
    pressed.current = true;
    send({
      text,
      outgoingText: messageWith(selections, text || (selections.length === 0 ? FILES_ONLY_MESSAGE : ''), readyPaths),
      decisions: selections,
      lane,
      attachments: readyPaths.map((path) => ({ path })),
      files: files.slice(),
    });
    rememberSentForScope(historyScopeKey, text);
    setHistory(getScopedSentHistory(historyScopeKey));
    decision.clear(selections);
    stage(null);
    return true;
  };

  return {
    place,
    note,
    setNote: decision.setNote,
    hasNote,
    speaks,
    /** Something is in the box besides answers. */
    dirty: hasNote || speaks || files.length > 0 || missing.length > 0 || lane !== null,
    maxChars,
    files,
    setFiles,
    addFiles,
    askChangedLine,
    uploads,
    retryUpload: upload,
    missingFiles: missing,
    dismissMissingFiles,
    lane,
    setLane,
    open,
    previewText,
    history,
    submit,
  };
}

export type CardReplyState = ReturnType<typeof useCardReply>;
