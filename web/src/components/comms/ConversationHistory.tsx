import { namesNobody } from '@dusk/shared';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDown, ArrowUp, FileText, Image, MapPin, Mic, RefreshCw, Sticker, UserRound, Video, type LucideIcon } from 'lucide-react';
import { ChatThread } from '@/components/chat/ChatThread';
import type { ChatMessage } from '@/components/chat/grouping';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { RichContent } from '@/components/rich/RichContent';
import { MessageScroller, MessageScrollerContent, useMessageScroller } from '@/components/ui/message-scroller';
import { mediaIn } from '@/lib/comms-words';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';
import { Button, useFingers } from './controls';
import { SenderName, type SayWhose } from './SenderName';

/** How many messages stand on the page when a conversation opens, and how many join per step up. */
const FIRST = 60;
const STEP = 80;
/** How far above the view older messages join, so a reader never reaches an edge. */
const AHEAD_PX = 800;
const MARK_MS = 2600;

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const MEDIA_ICON: Record<string, LucideIcon> = {
  Photo: Image,
  Video,
  'Voice note': Mic,
  Contact: UserRound,
  Location: MapPin,
  Document: FileText,
  Sticker,
};

/** A photo or a file is not stored here. The bubble says what it was, and its caption. */
function mediaBody(message: ChatMessage, channel: string): ReactNode {
  const media = mediaIn(message.text);
  if (!media) return undefined;
  const Icon = MEDIA_ICON[media.label] ?? FileText;
  return (
    <div className="flex flex-col gap-1.5">
      <span data-media-note className="inline-flex items-center gap-2 self-start rounded-lg bg-[var(--surface-raised)] py-1.5 pr-3 pl-2 text-[12px] leading-[16px] text-[var(--ink-secondary)] shadow-[0_0_0_1px_var(--hairline)]">
        <Icon className="size-4 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={1.7} aria-hidden />
        <span>
          <span className="text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 540' }}>{media.label}</span>
          {` · open it in ${channel}`}
        </span>
      </span>
      {media.caption && <RichContent content={media.caption} />}
    </div>
  );
}

const viewportOf = (el: HTMLElement | null) => el?.closest<HTMLElement>('[role="region"]') ?? null;

export interface MessageTarget {
  messageId: string;
  nonce: number;
}

export interface ConversationHistoryProps {
  messages: ChatMessage[];
  /** Whether the messages on the left say who wrote them. */
  named: boolean;
  /** Hears whether a name is the operator's own. */
  onSayWhose: SayWhose;
  /** Messages the reader cut short. Their whole text is in the channel. */
  shortened: ReadonlySet<string>;
  /** The reader keeps only the recent part of this conversation. */
  olderElsewhere: boolean;
  /** Reads further back, while the server holds older messages than the page. */
  onReadEarlier: (() => void) | null;
  channel: string;
  channelIcon: LucideIcon;
  nowMs: number;
  target: MessageTarget | null;
  /** The target was shown, or `false` when it is not in this conversation. */
  onTargetDone: (found: boolean) => void;
  state: 'ready' | 'loading' | 'failed';
  onRetry: () => void;
  /** Said in place of messages when there are none. */
  emptyLine: string;
}

interface RowsProps extends ConversationHistoryProps {
  rootRef: RefObject<HTMLDivElement | null>;
}

function HistoryRows({
  messages, named, onSayWhose, shortened, olderElsewhere, onReadEarlier, channel, channelIcon, nowMs, target, onTargetDone, state, onRetry, rootRef,
}: RowsProps) {
  // The window is held by the first message on the page, not by a count: messages that arrive at the
  // end, and old ones the reader drops, never move what is being read.
  const [firstId, setFirstId] = useState<string | null>(null);
  const known = firstId === null ? -1 : messages.findIndex((message) => message.id === firstId);
  const start = known >= 0 ? known : Math.max(0, messages.length - FIRST);
  const shown = useMemo(() => messages.slice(start), [messages, start]);
  useEffect(() => {
    if (known < 0 && messages[start]) setFirstId(messages[start].id);
  }, [known, messages, start]);

  const held = useRef<{ height: number; top: number } | null>(null);
  const showEarlier = useCallback(() => {
    const view = viewportOf(rootRef.current);
    if (view) held.current = { height: view.scrollHeight, top: view.scrollTop };
    setFirstId((current) => {
      const at = messages.findIndex((message) => message.id === current);
      return messages[Math.max(0, (at < 0 ? start : at) - STEP)]?.id ?? current;
    });
  }, [messages, rootRef, start]);
  // Older messages join above the view. Keep the line that is being read where it is.
  useIsoLayoutEffect(() => {
    const before = held.current;
    held.current = null;
    const view = viewportOf(rootRef.current);
    if (before && view) view.scrollTop = before.top + (view.scrollHeight - before.height);
  }, [start, rootRef]);

  const topRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const [top, view] = [topRef.current, viewportOf(rootRef.current)];
    if (start === 0 || !top || !view || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && showEarlier(),
      { root: view, rootMargin: `${AHEAD_PX}px 0px 0px 0px` }
    );
    observer.observe(top);
    return () => observer.disconnect();
  }, [start, showEarlier, rootRef]);

  // A point in the panel leads to its message: bring it on the page, into the middle, and ring it.
  const [markedId, setMarkedId] = useState<string | null>(null);
  const doneNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!target || doneNonce.current === target.nonce) return;
    const at = messages.findIndex((message) => message.id === target.messageId);
    if (at < 0) {
      // It may be in a conversation that is still read
      if (state === 'loading') return;
      doneNonce.current = target.nonce;
      onTargetDone(false);
      return;
    }
    if (at < start) {
      setFirstId(messages[Math.max(0, at - 10)].id);
      return;
    }
    doneNonce.current = target.nonce;
    const view = viewportOf(rootRef.current);
    const row = [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])]
      .find((el) => el.dataset.messageId === target.messageId);
    if (view && row) {
      const [outer, inner] = [view.getBoundingClientRect(), row.getBoundingClientRect()];
      view.scrollTop += inner.top - outer.top - Math.max(16, (outer.height - inner.height) / 2);
    }
    setMarkedId(target.messageId);
    onTargetDone(true);
  }, [target, messages, start, state, onTargetDone, rootRef]);
  useEffect(() => {
    if (!markedId) return;
    const timer = setTimeout(() => setMarkedId(null), MARK_MS);
    return () => clearTimeout(timer);
  }, [markedId]);

  return (
    <>
      <div ref={topRef} className="flex min-h-6 flex-col items-center justify-center pb-1">
        {start > 0 ? (
          <Button type="button" variant="ghost" leadingIcon={ArrowUp} data-show-earlier onClick={showEarlier}>
            Show earlier messages
          </Button>
        ) : state === 'failed' ? (
          <Button type="button" variant="ghost" leadingIcon={RefreshCw} data-read-rest onClick={onRetry}>
            Some messages could not be read. Try again
          </Button>
        ) : onReadEarlier || state === 'loading' ? (
          <Button
            type="button"
            variant="ghost"
            leadingIcon={ArrowUp}
            loading={state === 'loading'}
            disabled={state === 'loading'}
            data-read-earlier
            onClick={onReadEarlier ?? undefined}
          >
            {state === 'loading' ? 'Reading earlier messages' : 'Show earlier messages'}
          </Button>
        ) : olderElsewhere && (
          <p data-older-elsewhere className="py-1 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
            Older messages are in {channel}.
          </p>
        )}
      </div>
      <ChatThread
        messages={shown}
        nowMs={nowMs}
        channelIcon={channelIcon}
        markedId={markedId}
        showSenderNames={named}
        // The channel itself says that a message is theirs, so there is nothing to take back
        renderSender={(name, { side, signed }) =>
          (side === 'in' || signed) && !namesNobody(name) ? <SenderName name={name} mine={side === 'out'} onSay={onSayWhose} /> : undefined}
        renderBody={(message) => mediaBody(message, channel)}
        renderFooter={(message) =>
          shortened.has(message.id) ? (
            <p data-shortened className="mt-1 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">Shortened. The whole message is in {channel}.</p>
          ) : undefined
        }
      />
    </>
  );
}

/** Back to the end. Named "New messages" when something came in while the reader was higher up. */
function ToLatest({ messages }: { messages: ChatMessage[] }) {
  const fingers = useFingers();
  const { atEnd, scrollToEnd } = useMessageScroller();
  const lastId = messages.at(-1)?.id ?? null;
  const readTo = useRef(lastId);
  if (atEnd) readTo.current = lastId;
  const from = messages.findIndex((message) => message.id === readTo.current);
  const fresh = !atEnd && from >= 0 && messages.slice(from + 1).some((message) => message.side === 'in');

  return (
    <div data-jump-to-latest className="pointer-events-none sticky bottom-0 z-20 h-0">
      <AnimatePresence initial={false}>
        {!atEnd && (
          <motion.div
            className="absolute right-1 bottom-3 flex sm:right-0"
            initial={{ opacity: 0, scale: 0.94, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 4, transition: spring.moderate.exit }}
            transition={spring.moderate}
          >
            <button
              type="button"
              data-new-messages={fresh || undefined}
              aria-label={fresh ? undefined : 'Go to the newest message'}
              onClick={scrollToEnd}
              className={cn(
                'pointer-events-auto inline-flex items-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]',
                fresh
                  ? 'gap-1.5 bg-[var(--brand)] pr-3 pl-2.5 text-[12px] text-[var(--on-brand)] shadow-[0_4px_16px_rgb(17_25_48/0.18)]'
                  : 'justify-center bg-[var(--surface-raised)] text-[var(--ink-secondary)] shadow-[0_0_0_1px_var(--hairline-strong),0_2px_8px_rgb(17_25_48/0.10)] hover:text-[var(--ink)]',
                fingers ? 'h-11 min-w-11' : 'h-8 min-w-8'
              )}
            >
              <ArrowDown className="size-3.5" aria-hidden />
              {fresh && 'New messages'}
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function HistorySkeleton() {
  return (
    <div role="status" aria-label="Reading the messages" data-history-loading className="flex flex-col gap-3 py-4">
      {[['60%', 'start'], ['44%', 'end'], ['70%', 'start'], ['52%', 'start'], ['36%', 'end']].map(([width, side], i) => (
        <SkeletonBone key={i} className={`h-12 rounded-2xl ${side === 'end' ? 'self-end' : 'self-start'}`} style={{ width }} />
      ))}
    </div>
  );
}

/**
 * The messages of one conversation. It opens at the newest one, grows upwards while the reader
 * reads up, and stays where it is when something new arrives. Mount it with the conversation's key.
 */
export function ConversationHistory(props: ConversationHistoryProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { messages, state, onRetry, emptyLine } = props;
  return (
    <MessageScroller label="Messages" className="min-h-0 flex-1" viewportClassName="px-3 pt-1 pb-4 sm:px-5">
      <MessageScrollerContent className="mx-auto min-h-full w-full max-w-[760px]">
        <div ref={rootRef} className="flex min-h-full flex-1 flex-col">
          {messages.length > 0 ? (
            <HistoryRows {...props} rootRef={rootRef} />
          ) : state === 'loading' ? (
            <HistorySkeleton />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
              <p data-history-empty className="max-w-[320px] text-[13px] leading-[20px] text-[var(--ink-tertiary)]">
                {state === 'failed' ? 'These messages could not be read.' : emptyLine}
              </p>
              {state === 'failed' && (
                <Button type="button" variant="secondary" leadingIcon={RefreshCw} onClick={onRetry}>
                  Try again
                </Button>
              )}
            </div>
          )}
        </div>
      </MessageScrollerContent>
      {messages.length > 0 && <ToLatest messages={messages} />}
    </MessageScroller>
  );
}
