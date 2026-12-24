import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Gauge, Loader2, Mic, Paperclip, RotateCw, X } from 'lucide-react';
import { AskChangedLine } from '@/components/composer/AskChangedLine';
import { ComposerEdgeBanners } from '@/components/composer/ComposerEdgeBanners';
import {
  buildFallbackProviderCatalog,
  ModelEffortPicker,
  pickedWords,
  resolveWorkstreamEffort,
} from '@/components/composer/ModelEffortPicker';
import { Menu, MenuContent } from '@/components/Menu';
import { useMachinePlans } from '@/components/new-thread/useMachinePlans';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { DropdownLabel, DropdownTrigger } from '@/components/ui/dropdown';
import { InputMessage } from '@/components/ui/input-message';
import { MenuItem } from '@/components/ui/menu-item';
import { Tooltip, TooltipGroup } from '@/components/ui/tooltip';
import { useFinger } from '@/hooks/useMediaQuery';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import {
  appendVoiceTranscriptToStoredCardDraft,
  getNativeUserInputQuestionsHash,
} from '@/lib/draft-store';
import type { Source } from '@/lib/environments-api';
import { isControlTarget, isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import {
  ensureShortcutGuardInstalled,
  isShortcutSuppressedAfterInvoluntaryBlur,
  notifyNothingSent,
} from '@/lib/shortcut-guard';
import { pr11Api } from '@/lib/pr11-api';
import { useCanReach } from '@/lib/reach';
import type { ModelEffortSelection, ProviderCatalogEntry } from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot, InboxCard, Workstream } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formatElapsed } from '@/lib/voice-levels';
import { fileKey, type CardReplyState } from './useCardReply';
import { usePlanRooms } from './usePlanRooms';

const PILL =
  'relative inline-flex h-7 max-w-[168px] min-w-11 shrink items-center gap-1 rounded-full border border-[var(--hairline)] bg-[var(--surface)] px-2.5 @max-[22rem]/composer:px-2 pointer-coarse:ml-1 pointer-coarse:h-9 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1 text-[12px] leading-[16px] text-[var(--ink-secondary)] outline-none transition-colors hover:border-[var(--hairline-strong)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-50';

/** What a pill drops when the reply field is as narrow as a phone, so the controls stay on one row. */
const WIDE_ONLY = '@max-[26rem]/composer:hidden';

const HOLD_TO_TALK_MS = 220;

function VoiceBar({
  levels,
  elapsedMs,
  recording,
  onCancel,
  onStop,
}: {
  levels: number[];
  elapsedMs: number;
  recording: boolean;
  onCancel: () => void;
  onStop: () => void;
}) {
  return (
    <motion.div
      data-voice-bar={recording ? 'recording' : 'transcribing'}
      role="status"
      aria-live="polite"
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0 }}
      transition={spring.fast}
      className="overflow-hidden"
    >
      <div className="mb-2 flex h-10 items-center gap-2.5 rounded-xl border pointer-coarse:h-12 border-[var(--hairline)] bg-[var(--surface-subtle)] px-3">
        {recording ? (
          <>
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="absolute inset-0 animate-ping rounded-full bg-[var(--u-urgent)] opacity-60 motion-reduce:hidden" />
              <span className="relative h-2 w-2 rounded-full bg-[var(--u-urgent-strong)]" />
            </span>
            <span className="w-9 shrink-0 font-mono text-[12px] tabular-nums text-[var(--ink-secondary)]">
              {formatElapsed(elapsedMs)}
            </span>
            <span aria-hidden className="flex h-6 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden">
              {levels.map((level, i) => (
                <span
                  key={i}
                  className="w-[3px] shrink-0 rounded-full bg-[var(--brand)] transition-[height] duration-75"
                  style={{ height: `${Math.max(10, Math.round(level * 100))}%`, opacity: 0.35 + level * 0.65 }}
                />
              ))}
            </span>
            <span className="sr-only">Recording. {formatElapsed(elapsedMs)} so far.</span>
            <Button type="button" size="icon-compact" variant="ghost" aria-label="Discard recording" onClick={onCancel}>
              <X />
            </Button>
            <Button type="button" size="compact" variant="primary" leadingIcon={Check} onClick={onStop}>
              Use
            </Button>
          </>
        ) : (
          <>
            <Loader2 size={14} className="shrink-0 motion-safe:animate-spin text-[var(--ink-tertiary)]" aria-hidden />
            <span className="text-[12.5px] text-[var(--ink-secondary)]">Turning speech into text</span>
          </>
        )}
      </div>
    </motion.div>
  );
}

export interface PromptComposerHandle {
  focus: () => void;
}

export interface PromptComposerProps {
  card: InboxCard;
  reply: CardReplyState;
  snapshot: DashboardSnapshot;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** False while another surface owns the keyboard (batch select, the palette). */
  keysEnabled: boolean;
  placeholder?: string;
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  onOpenHealth?: () => void;
}

/**
 * The reply field under every card: always there, never focused for the operator. Text, files
 * and a dictated take all stay a draft until Send. Enter sends, Shift+Enter breaks the line,
 * and Cmd+Enter sends from anywhere on the card, the override fields included.
 */
export const PromptComposer = forwardRef<PromptComposerHandle, PromptComposerProps>(function PromptComposer(
  {
    card,
    reply,
    snapshot,
    onSnapshot,
    keysEnabled,
    placeholder,
    providerCatalog = [],
    onRefreshCatalog,
    onOpenHealth,
  },
  ref
) {
  const touch = useFinger();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const caret = useRef<{ start: number; end: number } | null>(null);
  const noteRef = useRef(reply.note);
  noteRef.current = reply.note;
  const send = async () => {
    // With a send on its way already, `submit` refuses a second one, and nothing is wrong with the text.
    if (!(await reply.submit()) && !reply.sending) notifyNothingSent();
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const toastLink = useMemo(() => cardToastRef(card), [card]);
  /** The paired machine that brings the card. Null for a card that this computer reads by itself. */
  const source = (card.metadata?.environment as Source | undefined) ?? null;
  /** The name of the other computer that the answer goes to, or null. */
  const elsewhere = source && !source.thisDevice ? source.environmentName : null;

  /** An agent is told where a file lies on its own computer, so only one on this computer can take files. */
  const refuseFiles = useCallback(
    () => cardToast.info('Files stay on this computer', { ...toastLink, description: `Send your answer to ${elsewhere} without them.` }),
    [elsewhere, toastLink]
  );
  // The browser opens a dropped file that nobody takes, in place of this page.
  const refuseDrop = elsewhere && {
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    },
    onDrop: (event: DragEvent) => {
      if (event.dataTransfer.files.length === 0) return;
      event.preventDefault();
      refuseFiles();
    },
  };

  const textarea = useCallback(() => rootRef.current?.querySelector('textarea') ?? null, []);
  const focus = useCallback(() => {
    const el = textarea();
    if (!el || el.disabled) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [textarea]);
  useImperativeHandle(ref, () => ({ focus }), [focus]);

  /** A dictated take lands where the caret was, as text the operator can still edit. */
  const insertTranscript = useCallback(
    (text: string) => {
      const value = noteRef.current;
      const el = textarea();
      const live = el && document.activeElement === el;
      const start = live ? el.selectionStart : (caret.current?.start ?? value.length);
      const end = live ? el.selectionEnd : (caret.current?.end ?? value.length);
      const before = value.slice(0, start);
      const after = value.slice(end);
      const lead = before && !/\s$/.test(before) ? ' ' : '';
      const tail = after && !/^\s/.test(after) ? ' ' : '';
      const next = `${before}${lead}${text}${tail}${after}`;
      const at = before.length + lead.length + text.length;
      reply.setNote(next, { keepAskChanged: true });
      caret.current = { start: at, end: at };
      requestAnimationFrame(() => {
        const field = textarea();
        if (field && document.activeElement === field) field.setSelectionRange(at, at);
      });
    },
    [reply, textarea]
  );
  const voiceCardSnapshotRef = useRef({
    cardId: card.id,
    askMessageId: card.askMessageId ?? null,
    questionsHash: getNativeUserInputQuestionsHash(card),
    title: card.title,
    summary: card.summary,
  });
  voiceCardSnapshotRef.current = {
    cardId: card.id,
    askMessageId: card.askMessageId ?? null,
    questionsHash: getNativeUserInputQuestionsHash(card),
    title: card.title,
    summary: card.summary,
  };
  const voiceTargetKey = `${card.id}::${card.askMessageId ?? ''}`;
  const voice = useVoiceRecorder(insertTranscript, {
    targetKey: voiceTargetKey,
    onBackgroundTranscript: (text, capturedTargetKey) => {
      const snap = voiceCardSnapshotRef.current;
      const [capturedCardId, capturedAskRaw] = capturedTargetKey ? capturedTargetKey.split('::') : [snap.cardId, snap.askMessageId ?? ''];
      const capturedAsk = capturedAskRaw ? capturedAskRaw : null;
      // If still mounted on the same card after an ask change, do not overwrite ask B's draft.
      if (capturedCardId === snap.cardId && capturedAsk !== snap.askMessageId) {
        cardToast.warning('Voice note not applied to newer ask', {
          cardId: snap.cardId,
          cardTitle: snap.title || snap.summary,
          description: 'This card updated with a newer ask while transcription finished.',
        });
        return;
      }
      appendVoiceTranscriptToStoredCardDraft(
        capturedCardId,
        capturedAsk,
        text,
        capturedCardId === snap.cardId ? snap.questionsHash : undefined
      );
      cardToast.success('Voice note saved to draft', {
        cardId: capturedCardId,
        cardTitle: snap.title || snap.summary,
        description: text.slice(0, 80),
      });
    },
    onDiscardedOnUnmount: () => {
      const snap = voiceCardSnapshotRef.current;
      cardToast.warning('Voice recording stopped', {
        cardId: snap.cardId,
        cardTitle: snap.title || snap.summary,
        description: 'Switching cards ended the live microphone take before transcription.',
      });
    },
  });
  const voiceAvailable = snapshot.voiceStatus.available;

  useEffect(() => {
    if (!voice.error) return;
    cardToast.error('Voice note not captured', { ...toastLink, description: voice.error });
    voice.clearError();
  }, [voice, toastLink]);

  // R or / puts the caret in the reply. Cmd+Enter sends from anywhere on the card.
  useEffect(() => {
    ensureShortcutGuardInstalled();
    if (!keysEnabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.isComposing) {
        if (isOverlayTarget(event.target)) return;
        // Inside the reply field the composer's own handler already sends.
        if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
        event.preventDefault();
        void sendRef.current();
        return;
      }
      if (!isPlainKey(event) || event.shiftKey) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      if (event.key === 'r' || event.key === 'R' || event.key === '/') {
        event.preventDefault();
        focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysEnabled, focus]);

  // Hold Space to talk: recording runs while the key is down, and the take becomes draft text.
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  useEffect(() => {
    if (!keysEnabled || !voiceAvailable || !reply.open) return;
    let timer: number | null = null;
    let holding = false;
    const onDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !isPlainKey(event) || event.shiftKey) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target) || isControlTarget(event.target)) return;
      event.preventDefault();
      if (event.repeat || timer !== null || holding) return;
      timer = window.setTimeout(() => {
        timer = null;
        holding = true;
        void voiceRef.current.start();
      }, HOLD_TO_TALK_MS);
    };
    const release = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (holding) {
        holding = false;
        voiceRef.current.stop();
      }
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') release();
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', release);
      release();
    };
  }, [keysEnabled, voiceAvailable, reply.open]);

  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const pastedFiles = Array.from(event.clipboardData.files);
      if (pastedFiles.length === 0) return;
      // When copying rich cells/text from spreadsheets or docs, the clipboard contains BOTH
      // plain text AND a synthetic raster image preview. Let normal text paste win in that case,
      // while standalone screenshots (no plain text) and real file objects (.txt, .csv, .pdf) attach.
      const plainText = event.clipboardData.getData('text/plain');
      const allSyntheticImages = pastedFiles.every(
        (file) => file.type.startsWith('image/') && (!file.name || /^image\.\w+$/i.test(file.name))
      );
      if (plainText && plainText.trim().length > 0 && allSyntheticImages) return;
      event.preventDefault();
      if (elsewhere) return void refuseFiles();
      const stamp = Date.now();
      reply.addFiles(
        pastedFiles.map((file, i) => {
          // Give unnamed clipboard screenshots a clean filename while keeping real filenames (e.g. .txt, .csv).
          if (file.type.startsWith('image/') && (!file.name || /^image\.\w+$/i.test(file.name))) {
            const ext = (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg');
            return new File([file], `pasted-${stamp}-${i + 1}.${ext}`, {
              type: file.type,
              lastModified: stamp + i,
            });
          }
          return file;
        })
      );
    },
    [reply, elsewhere, refuseFiles]
  );

  const workstream: Workstream | null = useMemo(
    () => (card.threadId ? (snapshot.workstreams.find((w) => w.threadId === card.threadId) ?? null) : null),
    [card.threadId, snapshot.workstreams]
  );
  /** The machine in whose T3 the thread is set, to one of the plans there. Undefined for one that is set on this computer. */
  const machine = workstream && source && source.threadId !== card.threadId ? source.environmentId : undefined;
  const reachable = useCanReach();
  /** What T3 there says of its plans, such as that one is signed out. It says nothing before it is connected. */
  const newsThere = useMemo(
    () => JSON.stringify([reachable, snapshot.environmentProviders?.filter(({ environmentId }) => environmentId === machine)]),
    [reachable, snapshot.environmentProviders, machine]
  );
  const onMachine = useMachinePlans(true, machine, newsThere);
  const roomsThere = usePlanRooms(pickerOpen && Boolean(machine), machine);

  const catalogEntries = useMemo(() => {
    // A plan of this computer can have the ID of another one there.
    if (machine) return onMachine.plans ?? [];
    return providerCatalog.length > 0
      ? providerCatalog
      : buildFallbackProviderCatalog(snapshot.subscriptions, {
          activeProviderId: workstream?.activeProvider,
          activeModel: workstream?.activeModel,
        });
  }, [machine, onMachine.plans, providerCatalog, snapshot.subscriptions, workstream?.activeProvider, workstream?.activeModel]);

  const activeSub = useMemo(() => {
    if (!workstream) return null;
    const listed = catalogEntries.find((e) => e.providerId === workstream.activeProvider) ?? null;
    return machine ? listed : snapshot.subscriptions.find((s) => s.providerId === workstream.activeProvider) ?? listed;
  }, [workstream, machine, catalogEntries, snapshot.subscriptions]);

  const resolvedWorkstreamEffort = useMemo(
    () => resolveWorkstreamEffort(workstream, catalogEntries),
    [workstream, catalogEntries]
  );

  const applyModelEffort = useCallback(
    async (sel: ModelEffortSelection) => {
      if (!workstream || savingModel) return;
      const prevProvider = workstream.activeProvider;
      const prevModel = workstream.activeModel;
      const prevEffort = resolvedWorkstreamEffort.effort;
      const prevEffortOptionId = resolvedWorkstreamEffort.effortOptionId;
      const unchanged =
        sel.providerId === prevProvider &&
        sel.model === prevModel &&
        (sel.effort ?? null) === (prevEffort ?? null);
      if (unchanged) {
        setPickerOpen(false);
        return;
      }
      const { threadId } = workstream;
      setSavingModel(true);
      try {
        const res = await pr11Api.configureThreadWithEffort(threadId, sel.providerId, sel.model, {
          effort: sel.effort,
          effortOptionId: sel.effortOptionId,
        });
        onSnapshot(res.snapshot);
        setPickerOpen(false);
        cardToast.success(`Model set to ${pickedWords(catalogEntries, sel)}`, {
          ...toastLink,
          description: 'Applies from the next turn.',
          action: prevModel
            ? {
                label: 'Undo',
                onAction: async () => {
                  try {
                    const back = await pr11Api.configureThreadWithEffort(threadId, prevProvider, prevModel, {
                      effort: prevEffort,
                      effortOptionId: prevEffortOptionId,
                    });
                    onSnapshot(back.snapshot);
                  } catch (err) {
                    cardToast.error('Could not restore the model', {
                      ...toastLink,
                      description: (err as Error).message,
                    });
                  }
                },
              }
            : undefined,
        });
      } catch (err) {
        cardToast.error('Model not changed', { ...toastLink, description: (err as Error).message });
      } finally {
        setSavingModel(false);
      }
    },
    [workstream, resolvedWorkstreamEffort, savingModel, catalogEntries, onSnapshot, toastLink]
  );

  const currentLane = workstream && workstream.lane !== 'unknown' ? workstream.lane : null;
  const pickLane = useCallback(
    (lane: 'min' | 'max') => {
      // Choosing the lane the thread is already on, or the staged one again, stages nothing.
      reply.setLane(lane === currentLane || lane === reply.lane ? null : lane);
    },
    [reply, currentLane]
  );
  const shownLane = reply.lane ?? currentLane;

  const waiting = reply.files.filter((file) => reply.uploads[fileKey(file)]?.status !== 'ready');
  const noteTooLong = reply.note.length > reply.maxChars;
  const showCharCounter = reply.note.length >= reply.maxChars - 500;
  const resolvedPlaceholder =
    placeholder ??
    (!reply.open
      ? 'Reopen this card to reply'
      : elsewhere
        ? `Reply to ${elsewhere}`
        : card.threadId
          ? 'Reply to the agent'
          : 'Add a note to this card');

  return (
    <div data-prompt-composer data-sending={reply.sending ? 'true' : undefined} className="@container/composer min-w-0" {...refuseDrop}>
      <ComposerEdgeBanners
        waits={reply.waits}
        activeSub={activeSub}
        elsewhere={elsewhere}
        onSwitchProvider={workstream ? () => setPickerOpen(true) : undefined}
        onOpenHealth={onOpenHealth}
      />
      {reply.askChangedLine && reply.open && <AskChangedLine mark={reply.askChangedLine} />}
      {reply.nativeQuestionChanged && reply.open && (
        <Banner
          role="alert"
          status="warning"
          size="compact"
          className="mb-2"
          data-native-question-changed
        >
          <BannerTitle>The pending T3 question changed. Review before sending.</BannerTitle>
          <BannerDescription>
            Edit your draft below or confirm you still want to send it against the updated question.
          </BannerDescription>
          <BannerActions>
            <BannerAction
              variant="primary"
              data-review-keep-draft
              onClick={reply.acknowledgeNativeQuestionChange}
            >
              Review &amp; keep draft
            </BannerAction>
          </BannerActions>
        </Banner>
      )}
      <AnimatePresence initial={false}>
        {reply.unconfirmed && (
          <motion.div
            key="unconfirmed"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.fast}
            className="overflow-hidden"
          >
            <Banner status="warning" size="compact" className="mb-2" data-unconfirmed={reply.unconfirmed.checked}>
              <BannerTitle>T3 did not confirm this reply in time</BannerTitle>
              <BannerDescription>
                {reply.unconfirmed.checked === 'missing'
                  ? 'It is not in the thread yet. Check again, or send it once more.'
                  : 'It may still have arrived. Check the thread before sending it again.'}
              </BannerDescription>
              <BannerActions>
                <BannerAction variant="primary" onClick={() => void reply.checkUnconfirmed()} disabled={reply.checking}>
                  {reply.checking ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 size={12} className="shrink-0 motion-safe:animate-spin" aria-hidden />
                      <span>Checking</span>
                    </span>
                  ) : (
                    'Verify'
                  )}
                </BannerAction>
                {reply.unconfirmed.checked === 'missing' && (
                  <BannerAction variant="secondary" onClick={() => void reply.retryUnconfirmed()} disabled={reply.sending || reply.checking}>
                    Retry
                  </BannerAction>
                )}
                <BannerAction variant="ghost" onClick={reply.dismissUnconfirmed}>
                  Dismiss
                </BannerAction>
              </BannerActions>
            </Banner>
          </motion.div>
        )}
        {(voice.recording || voice.transcribing) && (
          <VoiceBar
            key="voice"
            levels={voice.levels}
            elapsedMs={voice.elapsedMs}
            recording={voice.recording}
            onCancel={voice.cancel}
            onStop={voice.stop}
          />
        )}
      </AnimatePresence>

      {waiting.length > 0 && (
        <ul data-upload-status className="mb-1.5 flex flex-wrap gap-x-3 gap-y-1 px-1 text-[11.5px] leading-[16px]">
          {waiting.map((file) => {
            const state = reply.uploads[fileKey(file)];
            const failed = state?.status === 'error';
            return (
              <li
                key={fileKey(file)}
                className={cn(
                  'inline-flex min-w-0 items-center gap-1',
                  failed ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]'
                )}
              >
                {failed ? null : <Loader2 size={11} className="shrink-0 motion-safe:animate-spin" aria-hidden />}
                <span className="max-w-[220px] truncate">{file.name}</span>
                <span>{failed ? `did not upload: ${state.message}` : 'uploading'}</span>
                {failed && (
                  <button
                    type="button"
                    onClick={() => reply.retryUpload(file)}
                    className="inline-flex items-center gap-1 rounded px-1 text-[var(--brand-ink)] underline-offset-2 hover:underline"
                  >
                    <RotateCw size={10} aria-hidden />
                    Try again
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <InputMessage
        ref={rootRef}
        data-composer-input
        value={reply.note}
        onValueChange={reply.setNote}
        onSend={() => void send()}
        // A phone's keyboard has no Shift and Return: there Return starts a new line, and the button sends.
        onKeyDownCapture={(event) => {
          if (touch && event.key === 'Enter' && !event.metaKey && !event.ctrlKey && event.target instanceof HTMLTextAreaElement) event.stopPropagation();
        }}
        onKeyDown={(event) => {
          if (!(event.target instanceof HTMLTextAreaElement)) return;
          if (event.key === 'Escape') {
            event.stopPropagation();
            event.target.blur();
            return;
          }
          // Enter on an empty field still sends when answers are chosen above.
          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            !reply.hasNote &&
            reply.files.length === 0
          ) {
            event.preventDefault();
            void send();
          }
        }}
        placeholder={resolvedPlaceholder}
        disabled={!reply.open || Boolean(reply.unconfirmed)}
        minRows={1}
        maxRows={6}
        sendLabel="Send reply"
        files={elsewhere ? undefined : reply.files}
        onFilesChange={elsewhere ? undefined : reply.setFiles}
        accept=""
        maxFiles={100}
        filePreviewSize={64}
        history={reply.history}
        textareaProps={{
          'aria-label': 'Reply',
          onPaste,
          onSelect: (event) => {
            caret.current = { start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd };
          },
        }}
        leftSlot={({ openFilePicker }) => (
          <TooltipGroup>
            {/* A finger's buttons bring their own room, so the names in the pills get the rest. */}
            <span className="flex min-w-0 items-center gap-1 pointer-coarse:-ml-2 pointer-coarse:gap-0">
              {!elsewhere && (
                <Tooltip content="Attach files">
                  <Button
                    type="button"
                    size="icon-compact"
                    variant="ghost"
                    aria-label="Attach files"
                    className="shrink-0"
                    disabled={!reply.open}
                    onClick={() => openFilePicker()}
                  >
                    <Paperclip />
                  </Button>
                </Tooltip>
              )}
              {/* Beside a mouse the grey button says why it is grey. A finger never sees those words, and the
                  phone's keyboard has a microphone of its own. */}
              {(voiceAvailable || !touch) && (
                <Tooltip
                  content={voiceAvailable ? (voice.recording ? 'Stop and use' : 'Record a voice note') : 'Voice is not set up on this host'}
                  shortcut={voiceAvailable && !voice.recording ? 'Space' : undefined}
                >
                  <Button
                    type="button"
                    size="icon-compact"
                    variant={voice.recording ? 'secondary' : 'ghost'}
                    aria-label={voice.recording ? 'Stop recording' : 'Record a voice note'}
                    aria-pressed={voice.recording}
                    data-voice-button
                    className="shrink-0"
                    disabled={!voiceAvailable || !reply.open || voice.transcribing}
                    onClick={() => (voice.recording ? voice.stop() : void voice.start())}
                  >
                    <Mic />
                  </Button>
                </Tooltip>
              )}

              {workstream && catalogEntries.length > 0 && (
                <ModelEffortPicker
                  entries={catalogEntries}
                  providerId={workstream.activeProvider}
                  model={workstream.activeModel}
                  effort={resolvedWorkstreamEffort.effort}
                  mode="popover"
                  triggerVariant="pill"
                  side="top"
                  align="start"
                  open={pickerOpen}
                  onOpenChange={setPickerOpen}
                  rooms={machine ? roomsThere : undefined}
                  onRefreshCatalog={() => (machine ? onMachine.read() : onRefreshCatalog?.(false))}
                  saving={savingModel}
                  onSelect={(sel) => void applyModelEffort(sel)}
                />
              )}

              {snapshot.lanes && workstream && !source && (
                <Menu size="compact">
                  <DropdownTrigger
                    render={
                      <button
                        type="button"
                        className={cn(PILL, reply.lane && 'border-[var(--brand)]/45 bg-[var(--brand-soft)] text-[var(--brand-ink)]')}
                        title={reply.lane ? `Lane: ${reply.lane} on send` : `Lane: ${currentLane ?? 'not set'}`}
                        data-lane-pill={reply.lane ?? 'current'}
                      >
                        <Gauge size={12} className="shrink-0" aria-hidden />
                        <span className="truncate">
                          {shownLane ? (
                            <>
                              {shownLane}
                              <span className={WIDE_ONLY}> lane</span>
                              {reply.lane ? ' on send' : ''}
                            </>
                          ) : (
                            'Lane'
                          )}
                        </span>
                        <ChevronDown size={11} className={cn('shrink-0 opacity-70', WIDE_ONLY)} aria-hidden />
                      </button>
                    }
                  />
                  <MenuContent side="top" align="start" checkedIndex={shownLane === 'max' ? 1 : shownLane === 'min' ? 0 : undefined}>
                    <DropdownLabel>Lane, sent with your reply</DropdownLabel>
                    <MenuItem index={0} label="min lane" checked={shownLane === 'min'} onSelect={() => pickLane('min')} />
                    <MenuItem index={1} label="max lane" checked={shownLane === 'max'} onSelect={() => pickLane('max')} />
                  </MenuContent>
                </Menu>
              )}
            </span>
          </TooltipGroup>
        )}
      />
      {showCharCounter && (
        <p
          data-char-limit
          className={cn(
            'mt-1 px-1 text-right font-mono text-[11px] tabular-nums',
            noteTooLong ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]'
          )}
        >
          {reply.note.length.toLocaleString()} / {reply.maxChars.toLocaleString()} characters
          {noteTooLong ? ' (too long to send)' : ''}
        </p>
      )}
    </div>
  );
});
