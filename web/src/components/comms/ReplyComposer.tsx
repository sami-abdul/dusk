import { BRAND } from '@dusk/shared';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AlertTriangle, CloudOff, Mail, Reply, Send } from 'lucide-react';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { useFinger } from '@/hooks/useMediaQuery';
import { api } from '@/lib/api';
import { isOnItsWay } from '@/lib/comms';
import type { SentReply } from '@/lib/comms-people';
import { isTakenBack, readReplyLock, readSentWords, sentWordsMark, subscribeReplyLocks, unlockReply } from '@/lib/comms-reply-lock';
import { recipientOf, saveInOutlook, sendReply, takeBack, takeFocusReply } from '@/lib/comms-sending';
import { isReplyByAgent, readReply, writeReply } from '@/lib/comms-typed';
import { errorWords, whenWords } from '@/lib/comms-words';
import { sha256Hex } from '@/lib/draft-store';
import { notifyNothingSent } from '@/lib/shortcut-guard';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { ComposerField, ComposerFrame, ComposerWords, SLIDER_BOX } from './ComposerFrame';
import { Button, useFingers } from './controls';
import { useFieldMax } from './useFieldMax';

export interface ReplyComposerProps {
  item: CommsItem;
  /** The message it answers, when the person sent more than one. */
  answering: string | null;
  menu?: ReactNode;
  then?: ReactNode;
  offline: boolean;
  nowMs: number;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** The server has the reply, and sends it in a moment. */
  onTaken: () => void;
  /** The person found a reply there that nobody was sure of. */
  onSent: (reply: SentReply) => void;
  onUnsaved: (unsaved: boolean) => void;
}

/**
 * A reply that goes out through a linked account. Enter or the button sends the person's own words, and for a moment
 * they can be taken back. Words that an agent wrote are read over first, and go out with a slide.
 */
export function ReplyComposer({ item, answering, menu, then, offline, nowMs, onSnapshot, onTaken, onSent, onUnsaved }: ReplyComposerProps) {
  const [fingers, touch] = [useFingers(), useFinger()];
  const target = item.linkedReply!;
  const outgoing = isTakenBack(target.outgoing?.id) ? undefined : target.outgoing;
  const savesDraft = target.connectorId === 'outlook-zoho';
  const most = target.connectorId === 'slack' ? 4000 : 50_000;
  const name = recipientOf(item);
  const [body, setBodyState] = useState(() => readReply(item));
  const [byAgent, setByAgent] = useState(() => isReplyByAgent(item));
  const [readingOver, setReadingOver] = useState(false);
  /** What was pressed here and has no answer yet. */
  const [working, setWorking] = useState<'send' | 'undo' | 'arrived' | null>(null);
  const lock = useSyncExternalStore(subscribeReplyLocks, () => readReplyLock(item.id), () => null);
  const mark = useSyncExternalStore(subscribeReplyLocks, () => sentWordsMark(item.id), () => '');
  const own = mark ? readSentWords(item.id) : null;
  const openId = own?.id ?? lock?.replyId;
  // The button that was pressed says it until there is an answer
  const isSaid = working === 'send' ? lock?.step !== 'taken'
    : working === 'undo' && outgoing !== undefined && outgoing.id === openId && !isOnItsWay(outgoing);
  const isLeaving = isOnItsWay(outgoing) || (openId !== undefined && !isSaid);
  const unsure = working === null && lock && !lock.replyId ? lock : null;
  const maybeOut = unsure ? { id: null, text: body, at: unsure.at } : outgoing?.state === 'unsure' ? outgoing : null;
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(fieldRef, body, useFieldMax());
  const setBody = (text: string) => {
    setBodyState(text);
    writeReply(item, text);
    setByAgent(isReplyByAgent(item));
  };

  // A press changed what stands here. The keys go on with it, not with the page behind
  const sliderRef = useRef<HTMLDivElement>(null);
  const goTo = useRef<'field' | 'slider' | null>(takeFocusReply(item.id) ? 'field' : null);
  // Once a reply is settled, its words are gone from here, or back
  const isOpen = lock !== null || own !== null;
  const inFrame = isLeaving || maybeOut !== null || outgoing?.state === 'back';
  const wasOpen = useRef(isOpen);
  const wasInFrame = useRef(inFrame);
  useEffect(() => {
    if ((wasOpen.current && !isOpen) || (wasInFrame.current && !inFrame)) {
      setBodyState(readReply(item));
      setByAgent(isReplyByAgent(item));
      setReadingOver(false);
      takeFocusReply(item.id);
      goTo.current = 'field';
    }
    wasOpen.current = isOpen;
    wasInFrame.current = inFrame;
  }, [isOpen, inFrame, item]);
  useEffect(() => {
    const [to, slider] = [goTo.current, sliderRef.current?.querySelector<HTMLElement>('[role="slider"]')];
    const next = to === 'field' ? fieldRef.current : to === 'slider' ? slider : null;
    if (!next || (next as HTMLTextAreaElement).disabled) return;
    goTo.current = null;
    // Unless the operator went on somewhere else meanwhile
    const at = document.activeElement;
    if (!at || at === document.body || at.closest?.('[data-glass-toast]') || next.closest('[data-composer]')?.contains(at)) next.focus({ preventScroll: true });
  });

  const unsaved = body.trim().length > 0 && !isLeaving;
  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);
  useEffect(() => () => onUnsaved(false), [onUnsaved]);

  const atWork = useRef(false);
  /** One press at a time, however fast the next one comes. */
  const work = async (what: typeof working, press: () => Promise<boolean | void>): Promise<boolean> => {
    if (atWork.current) return false;
    atWork.current = true;
    setWorking(what);
    try {
      return (await press()) ?? true;
    } finally {
      atWork.current = false;
      setWorking(null);
    }
  };
  const cannotSend = !body.trim() || body.length > most || working !== null || offline;
  const send = (text: string) => work('send', async () => {
    if (!savesDraft) {
      const isTaken = await sendReply(item, text);
      if (isTaken) onTaken();
      return isTaken;
    }
    const isSaved = await saveInOutlook(item, text);
    if (isSaved) void api.getSnapshot().then(onSnapshot).catch(() => undefined);
    return isSaved;
  });
  const readOver = () => {
    goTo.current = 'slider';
    setReadingOver(true);
  };
  const undo = (replyId: string, didNotArrive = false) => work('undo', () => takeBack(item, replyId, didNotArrive));
  /** The operator looked and found the reply there: the conversation is answered. */
  const itArrived = (reply: { id: string | null; text: string; at: string }) => work('arrived', async () => {
    try {
      if (!savesDraft) {
        const res = await api.confirmComms(item.id, 'archive', undefined, {
          expectedBodyHash: item.sourceBodyHash ?? sha256Hex(item.fullText),
          expectedEventId: item.sourceMessageId ?? null,
          expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
          // Another tab, or this browser after it was closed, has no words. They were answered all the same
          arrivedReply: { text: reply.text, at: reply.at },
        });
        onSnapshot(res.snapshot);
      }
      if (reply.id === null) {
        writeReply(item, '');
        unlockReply(item.id);
      }
      if (!savesDraft) onSent({ itemId: item.id, text: reply.text, at: reply.at });
    } catch (error) {
      toast.error('Could not close the conversation', { description: errorWords(error) });
    }
  });

  /** How an agent's words go out. */
  const slider = (text: string) => (
    <div ref={sliderRef} className={SLIDER_BOX} data-reply-slider>
      <GlassSlideToConfirm
        size={fingers ? 'md' : 'sm'}
        shimmer={false}
        disabled={offline}
        onConfirm={async () => {
          // The slider goes back when this fails
          if (!(await send(text))) throw new Error('Nothing was sent');
        }}
        pendingLabel={savesDraft ? 'Saving' : 'Sending'}
        successLabel={savesDraft ? 'Draft saved' : 'Sending'}
      >
        {savesDraft ? 'Slide to save draft' : 'Slide to send'}
      </GlassSlideToConfirm>
    </div>
  );

  const via = target.connectorId === 'slack' ? 'as a reply in the thread' : `with the subject “${target.subject}”`;
  const from = target.from ? ` from ${target.from}` : '';
  const what = savesDraft
    ? <>Saves a draft in Outlook{from}. You send it there.</>
    : <>Sends{from} {`in ${item.channel}`}, {via}.</>;
  // For an email the address says which of theirs it is
  const to = `To ${target.connectorId === 'slack' ? name : target.recipient}`;

  if (isLeaving) {
    const replyId = (isOnItsWay(outgoing) ? outgoing.id : openId)!;
    const isGoing = outgoing?.state === 'going';
    const isBack = working === null && lock?.replyId === replyId && lock.step === 'back';
    // Until the server has it, its words stand nowhere else
    const isHeld = !isOnItsWay(outgoing) && lock?.step !== 'taken';
    return (
      <ComposerFrame
        data-linked-reply
        data-reply-sending={isGoing ? 'going' : isBack ? 'back' : isHeld ? 'asking' : 'waiting'}
        chip={{ tone: 'brand', icon: Send, label: !isGoing && isBack ? 'Taking it back' : 'Sending' }}
        to={to}
        menu={menu}
        hint={isGoing ? `${item.channel} gets it now.`
          : isBack ? `${BRAND.name} has not answered yet. It takes the reply back as soon as it does, unless that is out by then. Keep this page open until then.`
          : isHeld ? `${BRAND.name} has not answered yet. Your reply goes out once or not at all, and this will say which.`
          : 'It goes out in a moment, also when you close this page.'}
        right={!isGoing && (
          <Button type="button" variant="secondary" data-undo-reply loading={working === 'undo' || isBack} disabled={working !== null || isBack} onClick={() => void undo(replyId)}>
            Undo
          </Button>
        )}
      >
        {isHeld && own?.id === replyId && own.text && <ComposerWords data-reply-text>{own.text}</ComposerWords>}
      </ComposerFrame>
    );
  }

  if (maybeOut) {
    return (
      <ComposerFrame
        data-linked-reply
        data-reply-locked
        chip={{ tone: 'high', icon: AlertTriangle, label: savesDraft ? 'Not sure it was saved' : 'Not sure it arrived' }}
        to={to}
        menu={menu}
        hint={
          savesDraft
            ? `Outlook did not answer ${whenWords(maybeOut.at, nowMs)}. Look in its drafts first, so there are not two.`
            : `${item.channel} did not answer ${whenWords(maybeOut.at, nowMs)}. Look there first, so ${name} does not get it twice.`
        }
        left={
          <Button
            type="button"
            variant="secondary"
            data-reply-arrived
            loading={working === 'arrived'}
            disabled={working !== null || offline}
            onClick={() => void itArrived(maybeOut)}
          >
            {savesDraft ? 'It is there' : 'It arrived'}
          </Button>
        }
        right={
          <Button
            type="button"
            variant="ghost"
            data-reply-not-arrived
            loading={working === 'undo'}
            disabled={working !== null || (maybeOut.id !== null && offline)}
            onClick={() => (maybeOut.id === null ? unlockReply(item.id) : void undo(maybeOut.id, true))}
          >
            {savesDraft ? 'It is not there, write it again' : 'It did not arrive'}
          </Button>
        }
      >
        {maybeOut.text && <ComposerWords data-locked-text>{maybeOut.text}</ComposerWords>}
      </ComposerFrame>
    );
  }

  if (outgoing?.state === 'back') {
    return (
      <ComposerFrame
        data-linked-reply
        data-reply-back
        chip={{ tone: 'high', icon: AlertTriangle, label: 'Not sent' }}
        to={to}
        menu={menu}
        hint={outgoing.why}
        left={
          <Button type="button" variant="ghost" data-change-reply loading={working === 'undo'} disabled={working !== null || offline} onClick={() => void undo(outgoing.id)}>
            Change it
          </Button>
        }
        right={outgoing.byAgent ? slider(outgoing.text) : (
          <Button type="button" variant="primary" data-send-again loading={working === 'send'} disabled={working !== null || offline} onClick={() => void send(outgoing.text)}>
            Send it now
          </Button>
        )}
      >
        <ComposerWords data-reply-text className="text-[var(--ink)]">{outgoing.text}</ComposerWords>
      </ComposerFrame>
    );
  }

  if (readingOver) {
    return (
      <ComposerFrame
        data-linked-reply
        data-reply-review
        chip={offline
          ? { tone: 'high', icon: CloudOff, label: 'Offline' }
          : { tone: 'brand', icon: Reply, label: savesDraft ? 'Ready to save' : 'Ready to send' }}
        to={to}
        hint={offline ? `${BRAND.name} does not answer. Your reply is kept, and you can send it once it is back.` : what}
        then={savesDraft ? null : then}
        left={
          <Button
            type="button"
            variant="ghost"
            data-edit-reply
            disabled={working !== null}
            onClick={() => {
              goTo.current = 'field';
              setReadingOver(false);
            }}
          >
            Change it
          </Button>
        }
        right={slider(body)}
      >
        <ComposerWords data-reply-text className="text-[var(--ink)]">{body}</ComposerWords>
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
            data-send-reply={byAgent ? 'read-over' : 'now'}
            loading={working === 'send'}
            disabled={cannotSend}
            onClick={() => (byAgent ? readOver() : void send(body))}
          >
            {byAgent ? (savesDraft ? 'Read it over' : 'Read it over, then send') : savesDraft ? 'Save draft' : 'Send'}
          </Button>
        </>
      }
    >
      {target.firstLines && (
        <p data-first-lines className="mt-2 px-0.5 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          These are only the first lines. Open the mail in Zoho to read all of it.
        </p>
      )}
      {answering && (
        <p data-answering className="mt-2 truncate px-0.5 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">Answers “{answering}”</p>
      )}
      <ComposerField
        ref={fieldRef}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          // Safari ends the composition before the Enter that chose the word, and marks that key with 229
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || event.nativeEvent.keyCode === 229) return;
          if (event.altKey) return;
          // A phone's keyboard has no Shift and Return, so there Return starts a new line. So it does in an agent's
          // words, which nobody has read over yet.
          if (!event.metaKey && !event.ctrlKey && (event.shiftKey || touch || byAgent)) return;
          event.preventDefault();
          // A key that is held down sends once, whatever opens under it
          if (event.repeat) return;
          if (cannotSend) return notifyNothingSent();
          if (byAgent) readOver();
          else void send(body);
        }}
        enterKeyHint={touch || byAgent ? undefined : 'send'}
        aria-label="Reply"
        placeholder={`Write to ${name}`}
        rows={2}
        disabled={working !== null}
      />
    </ComposerFrame>
  );
}
