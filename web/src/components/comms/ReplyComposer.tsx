import { BRAND } from '@dusk/shared';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AlertTriangle, Check, CloudOff, Mail, Reply } from 'lucide-react';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { api, ApiError } from '@/lib/api';
import { lockReply, readReplyLock, subscribeReplyLocks, unlockReply } from '@/lib/comms-reply-lock';
import type { SentReply } from '@/lib/comms-people';
import { readReply, writeReply } from '@/lib/comms-typed';
import { errorWords, whenWords } from '@/lib/comms-words';
import { connectorsApi } from '@/lib/connectors-api';
import { sha256Hex } from '@/lib/draft-store';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { COMPOSER_FIELD, ComposerFrame, SLIDER_BOX } from './ComposerFrame';
import { Button, useFingers } from './controls';
import { useFieldMax } from './useFieldMax';

/**
 * Whether a failed send may still have gone out. An answer that refuses the reply says that nothing
 * did. No answer at all, or one that leaves it open, does not.
 */
export function mayHaveArrived(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 && error.status !== 501;
}

export interface ReplyComposerProps {
  item: CommsItem;
  /** The message it answers, when the person sent more than one. */
  answering: string | null;
  menu?: ReactNode;
  then?: ReactNode;
  offline: boolean;
  nowMs: number;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onSent: (reply: SentReply) => void;
  onUnsaved: (unsaved: boolean) => void;
}

/** A reply that goes out through a linked account: write, read it once more, slide. */
export function ReplyComposer({ item, answering, menu, then, offline, nowMs, onSnapshot, onSent, onUnsaved }: ReplyComposerProps) {
  const fingers = useFingers();
  const target = item.linkedReply!;
  const savesDraft = target.connectorId === 'outlook-zoho';
  const most = target.connectorId === 'slack' ? 4000 : 50_000;
  const [body, setBodyState] = useState(() => readReply(item));
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  /** It went out. What stands here now is only the end of the slide, until the conversation shows the reply. */
  const [done, setDone] = useState(false);
  const [resolving, setResolving] = useState(false);
  /** While a send is on its way from here, its lock is only for a page that never gets the answer. */
  const sending = useRef(false);
  const lock = useSyncExternalStore(
    subscribeReplyLocks,
    () => (sending.current ? null : readReplyLock(item.id)?.at ?? null),
    () => null
  );
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(fieldRef, body, useFieldMax());
  const setBody = (text: string) => {
    setBodyState(text);
    writeReply(item, text);
  };
  // New data can settle a reply that was not sure to have arrived. Then its text is gone from here too
  const wasLocked = useRef(lock !== null);
  useEffect(() => {
    if (wasLocked.current && !lock) setBodyState(readReply(item));
    wasLocked.current = lock !== null;
  }, [lock, item]);
  const payload = { commsId: item.id, recipient: target.recipient, subject: target.subject, body };

  // A press changed what stands here. The keys go on with it, not with the page behind
  const sliderRef = useRef<HTMLDivElement>(null);
  const goTo = useRef<'field' | 'slider' | null>(null);
  useEffect(() => {
    const [to, slider] = [goTo.current, sliderRef.current?.querySelector<HTMLElement>('[role="slider"]')];
    goTo.current = null;
    const next = to === 'field' ? fieldRef.current : to === 'slider' ? slider : null;
    // Unless the operator went on somewhere else meanwhile
    const at = next && document.activeElement;
    if (next && (!at || at === document.body || next.closest('[data-composer]')?.contains(at))) next.focus({ preventScroll: true });
  }, [token, lock]);

  const unsaved = body.trim().length > 0 && !done;
  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);
  useEffect(() => () => onUnsaved(false), [onUnsaved]);

  const review = async () => {
    if (busy || !body.trim()) return;
    setBusy(true);
    try {
      const { confirmationToken } = await connectorsApi.reviewReply(target.connectorId, payload);
      goTo.current = 'slider';
      setToken(confirmationToken);
    } catch (error) {
      toast.error('Could not prepare the reply', { description: errorWords(error) });
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    setBusy(true);
    // Locked before it leaves: after a reload nobody here knows whether it went out
    sending.current = true;
    const { at: sentAt } = lockReply(item.id);
    try {
      const result = await connectorsApi.confirmReply(target.connectorId, payload, token);
      if (savesDraft ? !result.draftSaved : !result.sent) throw new Error('The answer did not say whether it arrived.');
      setDone(true);
      writeReply(item, '');
      unlockReply(item.id);
      toast.success(savesDraft ? 'Draft saved in Outlook' : `Sent to ${target.recipient}`, {
        description: savesDraft ? 'Open Outlook and send it there.' : undefined,
      });
      void api.getSnapshot().then(onSnapshot).catch(() => undefined);
      // A draft in Outlook is not out yet, so the person still waits
      if (!savesDraft) onSent({ itemId: item.id, text: body, at: new Date().toISOString() });
    } catch (error) {
      setToken('');
      sending.current = false;
      if (mayHaveArrived(error)) {
        lockReply(item.id, sentAt);
        toast.warning('Not sure it arrived', { description: `Look in ${item.channel} before you send it again.` });
      } else {
        unlockReply(item.id);
        toast.error('Nothing was sent', { description: errorWords(error) });
      }
      throw error;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const writeAgain = () => {
    goTo.current = 'field';
    setToken('');
    unlockReply(item.id);
  };
  /** The operator looked and found the reply there: the conversation is answered. */
  const itArrived = async () => {
    const at = lock ?? new Date().toISOString();
    setResolving(true);
    try {
      if (!savesDraft) {
        const res = await api.confirmComms(item.id, 'archive', undefined, {
          expectedBodyHash: sha256Hex(item.fullText),
          expectedEventId: item.sourceMessageId ?? null,
          expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
          // The words are gone when the browser was closed since. Then there is no answer to show
          ...(body.trim() ? { arrivedReply: { text: body, at } } : {}),
        });
        onSnapshot(res.snapshot);
      }
      writeReply(item, '');
      setBodyState('');
      unlockReply(item.id);
      if (!savesDraft) onSent({ itemId: item.id, text: body, at });
    } catch (error) {
      toast.error('Could not close the conversation', { description: errorWords(error) });
    } finally {
      setResolving(false);
    }
  };

  const via = target.connectorId === 'slack' ? 'as a reply in the thread' : `with the subject “${target.subject}”`;
  const from = target.from ? ` from ${target.from}` : '';
  const what = savesDraft
    ? <>Saves a draft in Outlook{from}. You send it there.</>
    : <>Sends{from} {`in ${item.channel}`}, {via}.</>;
  const to = `To ${target.recipient}`;

  if (lock) {
    return (
      <ComposerFrame
        data-linked-reply
        data-reply-locked
        chip={{ tone: 'high', icon: AlertTriangle, label: savesDraft ? 'Not sure it was saved' : 'Not sure it arrived' }}
        to={to}
        menu={menu}
        hint={
          savesDraft
            ? `Outlook did not answer ${whenWords(lock, nowMs)}. Look in its drafts first, so there are not two.`
            : `${item.channel} did not answer ${whenWords(lock, nowMs)}. Look there first, so ${target.recipient} does not get it twice.`
        }
        left={
          <Button type="button" variant="secondary" data-reply-arrived loading={resolving} disabled={resolving || offline} onClick={() => void itArrived()}>
            {savesDraft ? 'It is there' : 'It arrived'}
          </Button>
        }
        right={
          <Button type="button" variant="ghost" data-reply-not-arrived disabled={resolving} onClick={writeAgain}>
            {savesDraft ? 'It is not there, write it again' : 'It did not arrive'}
          </Button>
        }
      >
        {body && <p data-locked-text className="mt-2 max-h-36 low:max-h-16 overflow-auto px-0.5 text-[14px] leading-[21px] break-words whitespace-pre-wrap text-[var(--ink-secondary)]">{body}</p>}
      </ComposerFrame>
    );
  }

  if (token) {
    return (
      <ComposerFrame
        data-linked-reply
        data-reply-review
        chip={done
          ? { tone: 'ok', icon: Check, label: savesDraft ? 'Saved in Outlook' : 'Sent' }
          : offline
            ? { tone: 'high', icon: CloudOff, label: 'Offline' }
            : { tone: 'brand', icon: Reply, label: savesDraft ? 'Ready to save' : 'Ready to send' }}
        to={to}
        hint={done
          ? savesDraft ? 'Open Outlook and send it there.' : 'It stands in the conversation now.'
          : offline ? `${BRAND.name} does not answer. Your reply is kept, and you can send it once it is back.` : what}
        then={savesDraft || done ? null : then}
        left={<Button type="button" variant="ghost" data-edit-reply disabled={busy || done} onClick={writeAgain}>Change it</Button>}
        right={
          <div ref={sliderRef} className={SLIDER_BOX} data-reply-slider>
            <GlassSlideToConfirm
              size={fingers ? 'md' : 'sm'}
              shimmer={false}
              disabled={offline}
              onConfirm={send}
              pendingLabel={savesDraft ? 'Saving' : 'Sending'}
              successLabel={savesDraft ? 'Draft saved' : 'Sent'}
            >
              {savesDraft ? 'Slide to save draft' : 'Slide to send'}
            </GlassSlideToConfirm>
          </div>
        }
      >
        <p data-reply-text className="mt-2 max-h-52 low:max-h-16 overflow-auto px-0.5 text-[14px] leading-[21px] break-words whitespace-pre-wrap text-[var(--ink)]">{body}</p>
      </ComposerFrame>
    );
  }

  return (
    <ComposerFrame
      data-linked-reply
      chip={offline
        ? { tone: 'high', icon: CloudOff, label: 'Offline' }
        : savesDraft
          ? { tone: 'brand', icon: Mail, label: 'Saves in Outlook' }
          : { tone: 'brand', icon: Reply, label: 'You can answer here' }}
      to={to}
      menu={menu}
      hint={offline ? `${BRAND.name} does not answer. Your text is kept, and you can send it once it is back.` : what}
      then={savesDraft ? null : then}
      right={
        <>
          {body.length > most * 0.9 && (
            <span className={`text-[12px] tabular-nums ${body.length > most ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]'}`}>
              {`${body.length} of ${most}`}
            </span>
          )}
          <Button
            type="button"
            variant="primary"
            data-review-reply
            loading={busy}
            disabled={!body.trim() || body.length > most || busy || offline}
            onClick={() => void review()}
          >
            {savesDraft ? 'Read it over' : 'Read it over, then send'}
          </Button>
        </>
      }
    >
      {answering && (
        <p data-answering className="mt-2 truncate px-0.5 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">Answers “{answering}”</p>
      )}
      <textarea
        ref={fieldRef}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void review();
        }}
        aria-label="Reply"
        placeholder={`Write to ${target.recipient}`}
        data-composer-field
        rows={2}
        disabled={busy}
        className={`mt-2 ${COMPOSER_FIELD}`}
      />
    </ComposerFrame>
  );
}
