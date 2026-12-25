import type { DraftLaterActivity } from '@dusk/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api, ApiError } from '@/lib/api';
import { commsApi, type LaterCheck } from '@/lib/comms-api';
import { endDraft, holdDraft, isSlideUnheard, keptDrafts, releaseDraft } from '@/lib/comms-held-drafts';
import {
  clearCommsRequestId,
  clearUncertainCommsRevision,
  executeCommsRevisionRequest,
  laterRevisionRequest,
  readOrCreateCommsRequestId,
  readUncertainCommsRevision,
  type CommsRevisionRetry,
  type UncertainCommsRevision,
} from '@/lib/comms-revision';
import {
  forgetTyped,
  readDraftText,
  rememberTyped,
  revisionNoteKey,
  typedForOlderDraft,
  writeDraftText,
} from '@/lib/comms-typed';
import { errorWords, excerptOf } from '@/lib/comms-words';
import { copyText } from '@/lib/copy-text';
import { clearScopedDraft, readScopedDraft, sha256Hex, simpleTextHash, writeScopedDraft } from '@/lib/draft-store';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { CopyHeld, copyAfter, copyDecision, useLaterCheck } from './useLaterCheck';

/** The draft a confirmation is about, taken when the slide ended. */
export interface ConfirmTarget {
  id: string;
  contact: string;
  channel: string;
  workspace: string;
  bodyHash: string;
  eventId: string | null;
  notDelivered?: boolean;
}

/** A question asked before something happens with a draft: something came after it in its thread. */
export type LaterAsk =
  | { mode: 'copy'; check: LaterCheck }
  | { mode: 'send'; activity: DraftLaterActivity; target: ConfirmTarget }
  | { mode: 'revise'; activity: DraftLaterActivity; note: string; retry?: CommsRevisionRetry };

/** Changes when the draft is another one: its ID, its person, its channel, its ask or its text. */
export const draftConfirmKey = (item: CommsItem) =>
  `${item.id}:${item.contact}:${item.channel}:${item.sourceMessageId ?? ''}:${simpleTextHash(item.fullText ?? item.preview ?? '')}`;

/** What the note says after a confirmation: the words the agent got, or else which draft it was. */
export function sentNote(item: Pick<CommsItem, 'fullText' | 'threadId'>, dispatched: unknown): string {
  if (typeof dispatched === 'string' && dispatched.trim()) return `The agent got: ${dispatched.trim()}`;
  const words = `“${excerptOf(item.fullText)}”`;
  return item.threadId ? `${words} The agent was told.` : words;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Everything that can be done with one draft, and the rules that keep it from being confirmed twice
 * or in a form the operator did not see. Mount it under `draftConfirmKey`: another draft is another
 * mount, so nothing typed or asked for one draft can reach the next.
 */
export function useDraftActions({ item, waiting = NONE, onSnapshot, onConfirmed, stamp }: {
  item: CommsItem;
  /** The IDs of this person's drafts that wait to be checked. What was typed for those stays theirs. */
  waiting?: ReadonlySet<string>;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** After the server confirmed, never before. */
  onConfirmed: () => void;
  /** Changes with every sync, to look for later activity again. */
  stamp: string;
}) {
  const bodyHash = useMemo(() => item.sourceBodyHash ?? sha256Hex(item.fullText), [item.sourceBodyHash, item.fullText]);
  const confirmKey = draftConfirmKey(item);
  const noteKey = revisionNoteKey(item);

  // ---- Text and note ----
  const [draft, setDraft] = useState(() => readDraftText(item));
  const [older, setOlder] = useState(() => typedForOlderDraft(item, keptDrafts(waiting)));
  // A draft that waited beside this one can go away while this one is open. Then its text is on offer
  const waits = [...waiting].sort().join('|');
  const [seenWaits, setSeenWaits] = useState(waits);
  if (seenWaits !== waits) {
    setSeenWaits(waits);
    setOlder(typedForOlderDraft(item, keptDrafts(waiting)));
  }
  const [uncertainRevision, setUncertainRevision] = useState<UncertainCommsRevision | null>(() =>
    readUncertainCommsRevision(item.workspace, item.id, bodyHash, true)
  );
  const [note, setNoteState] = useState(() => {
    const saved = readScopedDraft(noteKey, bodyHash);
    if (saved && !saved.sourceChanged) return saved.value;
    if (saved?.sourceChanged) clearScopedDraft(noteKey);
    return uncertainRevision?.note ?? '';
  });

  const setText = useCallback(
    (text: string) => {
      setDraft({ text, sourceChanged: false });
      writeDraftText(item, text);
    },
    [item]
  );
  const setNote = useCallback(
    (next: string) => {
      setNoteState(next);
      // The warning about an unsure request belongs to its exact words
      if (uncertainRevision && next.trim() !== uncertainRevision.note) {
        clearUncertainCommsRevision(item.workspace, item.id);
        setUncertainRevision(null);
      }
      writeScopedDraft(noteKey, next, bodyHash, '');
      rememberTyped(item, { note: next });
    },
    [item, noteKey, bodyHash, uncertainRevision]
  );
  /** Lets go of what was typed for the draft before this one, and keeps what was typed for this one. */
  const dropOlder = useCallback(() => {
    const [text, keptNote] = [draft.text, note];
    forgetTyped(item, keptDrafts(waiting));
    if (text !== item.fullText) writeDraftText(item, text);
    if (keptNote.trim()) {
      writeScopedDraft(noteKey, keptNote, bodyHash, '');
      rememberTyped(item, { note: keptNote });
    }
    setOlder(null);
  }, [draft.text, note, item, waiting, noteKey, bodyHash]);
  /** Takes it over in place of what stands here. */
  const takeOlder = useCallback(() => {
    if (!older) return;
    dropOlder();
    if (older.text !== null) setText(older.text);
    if (older.note !== null) setNote(older.note);
  }, [older, dropOlder, setText, setNote]);

  // ---- Later activity ----
  const [laterAsk, setLaterAsk] = useState<LaterAsk | null>(null);
  /** The later message the operator already said yes to, so the same question comes once. */
  const answered = useRef<string | null>(null);
  const later = useLaterCheck(item, stamp);

  // ---- In the middle of it ----
  // A copy or a slide holds the draft until its end is known, a request only while it runs or its question is open
  /** False once the operator has walked on. A question that comes up then is said in a note. */
  const looking = useRef(true);
  useEffect(() => {
    looking.current = true;
    return () => {
      looking.current = false;
      releaseDraft(item.id);
    };
  }, [item.id]);

  // ---- Copy ----
  const [copying, setCopying] = useState(false);
  /** The words that were copied. Once the draft is changed, those are not the ones to send. */
  const [copied, setCopied] = useState<string | null>(null);
  const copy = useCallback(
    async (anyway = false) => {
      if (copying || item.missingLinks) return;
      setCopying(true);
      holdDraft(item.id);
      try {
        // A question the operator said yes to is not asked again
        const settled = (check: LaterCheck): LaterCheck =>
          check.state === 'later' && check.activity.messageId === answered.current ? { state: 'clear' } : check;
        const kept: LaterCheck | undefined = anyway ? { state: 'clear' } : later.kept();
        const known = kept === undefined ? undefined : settled(kept);
        let how: 'copy' | 'copy_unchecked';
        if (known === undefined) {
          how = await copyAfter(draft.text, later.answer().then(settled));
        } else {
          const decision = copyDecision(known);
          if (decision === 'ask') throw new CopyHeld(known);
          how = decision;
          if (!(await copyText(draft.text))) throw new Error('The browser did not copy it');
        }
        setLaterAsk(null);
        setCopied(draft.text);
        holdDraft(item.id, { mayBeOut: true });
        toast.success('Draft copied', {
          description: how === 'copy_unchecked'
            ? `T3 could not be read, so look into the thread before you send it in ${item.channel}.`
            : `Paste it into ${item.channel} and send it yourself.`,
        });
      } catch (error) {
        if (error instanceof CopyHeld) {
          if (!looking.current) {
            return void toast.warning('Not copied yet', { description: `There is a question about the draft for ${item.contact}. Open it and press Copy again.` });
          }
          setLaterAsk({ mode: 'copy', check: error.check });
          if (error.check.state === 'later') void commsApi.laterAsked(item.id).catch(() => undefined);
        } else if (looking.current) {
          // Now they do it by hand, which nobody hears about
          holdDraft(item.id, { mayBeOut: true });
          toast.error('Could not copy', { description: 'Select the text of the draft and copy it by hand.' });
        } else {
          toast.error('Could not copy', { description: `Open the draft for ${item.contact} and press Copy again.` });
        }
      } finally {
        setCopying(false);
      }
    },
    [copying, later, draft.text, item]
  );
  const copyAnyway = useCallback(() => {
    if (laterAsk?.mode === 'copy' && laterAsk.check.state === 'later') answered.current = laterAsk.check.activity.messageId;
    return copy(true);
  }, [laterAsk, copy]);

  // ---- Confirm that the operator sent it ----
  const [confirming, setConfirming] = useState(false);
  const confirmingRef = useRef(false);
  const [uncertainConfirm, setUncertainConfirm] = useState(false);
  const liveKey = useRef(confirmKey);
  liveKey.current = confirmKey;

  /**
   * Tells T3 that the operator sent the draft. When something came after it in its thread, the server
   * asks first and nothing goes out: the question shows, and "I sent this one" repeats the request
   * naming the newest later message the operator saw.
   */
  const confirmDraftSent = useCallback(
    async (target: ConfirmTarget, sendAnyway?: string) => {
      if (confirmingRef.current) return;
      confirmingRef.current = true;
      setConfirming(true);
      const unheard = isSlideUnheard(item.id);
      holdDraft(item.id, { mayBeOut: true, unheard: true });
      const storageKey = `ci.commsConfirm.${target.id}.${target.bodyHash}`;
      const clientRequestId = readOrCreateCommsRequestId(storageKey, 'comms-confirm');
      try {
        const res = await api.confirmComms(target.id, 'approved_sent', undefined, {
          expectedBodyHash: target.bodyHash,
          expectedEventId: target.eventId,
          expectedContact: target.contact,
          expectedChannel: target.channel,
          clientRequestId,
          ...(target.notDelivered ? { confirmNotDelivered: true } : {}),
          ...(sendAnyway ? { sendAnyway } : {}),
        });
        clearCommsRequestId(storageKey);
        clearUncertainCommsRevision(target.workspace, target.id);
        forgetTyped(item, keptDrafts(waiting));
        setUncertainRevision(null);
        setUncertainConfirm(false);
        setLaterAsk(null);
        endDraft(item.id);
        onSnapshot(res.snapshot);
        toast.success(`Marked sent for ${target.contact}`, {
          description: sentNote(item, (res as { dispatchedMessage?: unknown }).dispatchedMessage),
        });
        onConfirmed();
      } catch (err) {
        if (err instanceof ApiError && err.laterActivity) setLaterAsk({ mode: 'send', activity: err.laterActivity, target });
        if (err instanceof ApiError && err.uncertainConfirmation) setUncertainConfirm(true);
        const refused =
          err instanceof ApiError &&
          (err.dispatchFailedBeforeDelivery || (err.status >= 400 && err.status < 500 && err.status !== 409));
        if (refused) clearCommsRequestId(storageKey);
        // Nothing went out with this slide. One before it can still be without an answer
        if (refused || (err instanceof ApiError && err.laterActivity)) holdDraft(item.id, { unheard });
        throw err;
      } finally {
        confirmingRef.current = false;
        setConfirming(false);
      }
    },
    [item, waiting, onSnapshot, onConfirmed]
  );
  /** T3 says that a closed draft is over: the agent knows that it was sent, or T3 holds it no more. */
  const settle = useCallback((state: 'sent' | 'gone') => {
    if (state === 'sent' && isSlideUnheard(item.id)) {
      // The answer that a slide from here never got. Without it the next draft would invite to slide again
      forgetTyped(item, keptDrafts(waiting));
      toast.success(`Marked sent for ${item.contact}`, { description: sentNote(item, null) });
    }
    endDraft(item.id);
  }, [item, waiting]);

  /** What the slider runs. The request names exactly the draft that was on screen. */
  const confirm = useCallback(async () => {
    const targetContact = item.contact;
    const targetChannel = item.channel;
    const targetEventId = item.sourceMessageId ?? null;
    if (liveKey.current !== confirmKey) {
      throw new Error('This draft changed before it was confirmed. Read the new one and slide again.');
    }
    await confirmDraftSent(
      {
        id: item.id,
        contact: targetContact,
        channel: targetChannel,
        workspace: item.workspace,
        bodyHash,
        eventId: targetEventId,
      },
      answered.current ?? undefined
    );
  }, [item, bodyHash, confirmKey, confirmDraftSent]);
  const showConfirmError = useCallback((err: unknown) => {
    if (err instanceof ApiError && (err.laterActivity || err.uncertainConfirmation)) {
      // The question that came up stands above the draft
      if (looking.current) return;
      return void toast.warning(`Not confirmed yet for ${item.contact}`, { description: 'There is a question about that draft. Open it and slide again.' });
    }
    // The draft keeps its request ID, and the server confirms each draft once
    toast.error(err instanceof TypeError ? 'Not sure that it was confirmed' : 'Not confirmed', {
      description: errorWords(err, 'Try again, it counts only once.'),
    });
  }, [item.contact]);
  const retryConfirm = useCallback(
    () => confirmDraftSent({
      id: item.id, contact: item.contact, channel: item.channel, workspace: item.workspace, bodyHash,
      eventId: item.sourceMessageId ?? null, notDelivered: true,
    }).catch((err: unknown) => {
      if (!(err instanceof ApiError && err.uncertainConfirmation)) return showConfirmError(err);
      toast.warning('Still not sure that the agent heard about it', { description: 'Look into the thread.' });
    }),
    [item, bodyHash, confirmDraftSent, showConfirmError]
  );

  // ---- Ask the agent for changes ----
  const [revising, setRevising] = useState(false);
  const revisingRef = useRef(false);
  const requestRevision = useCallback(
    async (
      text: string,
      opts?: { allowRetry?: boolean; confirmNotDelivered?: boolean; overrideClientRequestId?: string; sendAnyway?: string }
    ) => {
      const words = text.trim();
      if (!words || revisingRef.current) return;
      revisingRef.current = true;
      setRevising(true);
      holdDraft(item.id);
      try {
        const result = await executeCommsRevisionRequest({
          item,
          note: words,
          currentUncertain: uncertainRevision,
          allowRetry: opts?.allowRetry,
          confirmNotDelivered: opts?.confirmNotDelivered,
          overrideClientRequestId: opts?.overrideClientRequestId,
          sendAnyway: opts?.sendAnyway ?? answered.current ?? undefined,
        });
        if (result.outcome !== 'asked') releaseDraft(item.id);
        if (result.outcome === 'asked' && result.laterActivity) {
          if (!looking.current) {
            toast.warning('Your note did not go out yet', { description: `There is a question about the draft for ${item.contact}. Open it and send the note again.` });
          }
          setLaterAsk({
            mode: 'revise',
            activity: result.laterActivity,
            note: words,
            ...(opts?.allowRetry
              ? {
                  retry: {
                    allowRetry: true as const,
                    confirmNotDelivered: opts.confirmNotDelivered,
                    overrideClientRequestId: opts.overrideClientRequestId ?? result.clientRequestId,
                  },
                }
              : {}),
          });
        } else if (result.outcome === 'sent') {
          setLaterAsk(null);
          setUncertainRevision(null);
          setNoteState('');
          rememberTyped(item, { note: '' });
          // The agent changes it, so this version does not go out
          endDraft(item.id);
          if (result.snapshot) onSnapshot(result.snapshot);
        } else if (result.outcome === 'failed') {
          setUncertainRevision(null);
        } else if (result.uncertainRevision) {
          setUncertainRevision(result.uncertainRevision);
        }
      } finally {
        revisingRef.current = false;
        setRevising(false);
      }
    },
    [item, uncertainRevision, onSnapshot]
  );
  const dismissUncertainRevision = useCallback(() => {
    clearUncertainCommsRevision(item.workspace, item.id);
    setUncertainRevision(null);
  }, [item]);

  /** The answer "yes, this one" to a question about later activity. */
  const answerYes = useCallback(() => {
    if (!laterAsk) return;
    if (laterAsk.mode === 'copy') return void copyAnyway();
    if (laterAsk.mode === 'send') {
      return void confirmDraftSent(laterAsk.target, laterAsk.activity.messageId).catch(showConfirmError);
    }
    const next = laterRevisionRequest(laterAsk, note);
    void requestRevision(next.note, next.opts);
  }, [laterAsk, copyAnyway, confirmDraftSent, showConfirmError, requestRevision, note]);

  return {
    text: draft.text,
    sourceChanged: draft.sourceChanged,
    setText,
    loadLatest: () => setText(item.fullText),
    edited: draft.text !== item.fullText,
    older,
    takeOlder,
    dropOlder,
    note,
    setNote,
    copy: () => copy(),
    copying,
    copied: copied === draft.text,
    copiedByHand: () => holdDraft(item.id, { mayBeOut: true }),
    confirm,
    confirming,
    showConfirmError,
    uncertainConfirm,
    retryConfirm,
    requestRevision,
    revising,
    uncertainRevision: uncertainRevision && uncertainRevision.note === note.trim() ? uncertainRevision : null,
    dismissUncertainRevision,
    laterAsk,
    /** What T3 says about the draft now. */
    look: later.answer,
    settle,
    answerYes,
    answerNo: () => {
      setLaterAsk(null);
      releaseDraft(item.id);
    },
    /** "Yes" is off while the box for the change is empty. */
    yesDisabled: laterAsk?.mode === 'revise' && !laterRevisionRequest(laterAsk, note).note,
    unsaved: draft.text !== item.fullText || note.trim().length > 0 || uncertainRevision !== null,
  };
}

export type DraftActions = ReturnType<typeof useDraftActions>;
