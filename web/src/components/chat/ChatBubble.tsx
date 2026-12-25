import { forwardRef, useState, type CSSProperties, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { Check, CheckCheck, Clock, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineMediaSkeleton } from '@/components/LoadingSkeleton';
import { RichContent } from '@/components/rich/RichContent';
import { exceedsLineBudget } from '@/components/rich/text';
import { ToneBadge, type Tone } from '@/components/ToneBadge';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';
import { avatarHue, bubbleRadius, initialsOf, localClock, type ChatDelivery, type ChatMessage } from './grouping';
import type { CommsReaction } from '@dusk/shared/types';

interface GroupedReaction {
  emoji: string;
  count: number;
  hasOwn: boolean;
  label: string;
}

/** Groups standing reactions by emoji in order of first appearance, naming who reacted for tooltips and screen readers. */
function groupReactions(reactions: readonly CommsReaction[]): GroupedReaction[] {
  const byEmoji = new Map<string, { count: number; hasOwn: boolean; names: string[] }>();
  for (const reaction of reactions) {
    const entry = byEmoji.get(reaction.emoji) ?? { count: 0, hasOwn: false, names: [] };
    entry.count += 1;
    if (reaction.by === 'you') {
      entry.hasOwn = true;
      if (!entry.names.includes('You')) entry.names.unshift('You');
    } else {
      const who = reaction.name?.trim() || 'Someone';
      if (!entry.names.includes(who)) entry.names.push(who);
    }
    byEmoji.set(reaction.emoji, entry);
  }
  return [...byEmoji.entries()].map(([emoji, { count, hasOwn, names }]) => ({
    emoji,
    count,
    hasOwn,
    label: `${names.join(', ')} reacted with ${emoji}`,
  }));
}

/** Lines a past message shows before it folds behind "Show more". */
export const CLAMP_LINES = 14;

/** A 24px avatar: the sender's initials on a quiet tint of their own, with the channel's icon. */
export function ChatAvatar({ name, icon: Icon }: { name: string; icon?: LucideIcon }) {
  return (
    <span
      data-chat-avatar
      aria-hidden
      style={{ '--av-h': avatarHue(name) } as CSSProperties}
      className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--av-h)_38%_88%)] text-[9.5px] leading-none font-semibold tracking-[0.02em] text-[hsl(var(--av-h)_45%_26%)] select-none dark:bg-[hsl(var(--av-h)_22%_30%)] dark:text-[hsl(var(--av-h)_45%_86%)]"
    >
      {initialsOf(name)}
      {Icon && (
        <span className="absolute -right-1 -bottom-1 inline-flex size-3.5 items-center justify-center rounded-full border border-[var(--hairline)] bg-[var(--surface-raised)] text-[var(--ink-secondary)]">
          <Icon className="size-2" strokeWidth={2} />
        </span>
      )}
    </span>
  );
}

const DELIVERY: Record<ChatDelivery, { icon: LucideIcon; label: string; className: string }> = {
  pending: { icon: Clock, label: 'Sending', className: 'text-[var(--ink-tertiary)]' },
  queued: { icon: Clock, label: 'Queued', className: 'text-[var(--u-high-ink)]' },
  sent: { icon: Check, label: 'Sent', className: 'text-[var(--ink-tertiary)]' },
  read: { icon: CheckCheck, label: 'Delivered', className: 'text-[var(--brand-ink)]' },
};

export function DeliveryTicks({ state }: { state: ChatDelivery }) {
  const { icon: Icon, label, className } = DELIVERY[state];
  return (
    <span role="img" aria-label={label} data-delivery={state} className={cn('inline-flex', className)}>
      <Icon className="size-3" strokeWidth={2} aria-hidden />
    </span>
  );
}

/** The date marker between days. It sticks to the top of the thread while its day scrolls by. */
export function DatePill({ label }: { label: string }) {
  return (
    <div data-date-pill-row className="pointer-events-none sticky top-2 z-30 flex justify-center py-1.5">
      <span
        data-date-pill
        className="rounded-full border border-[var(--hairline)] bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] leading-[16px] text-[var(--ink-tertiary)] shadow-[0_1px_2px_rgb(17_25_48/0.05)]"
      >
        {label}
      </span>
    </div>
  );
}

export interface ChatBubbleProps {
  message: ChatMessage;
  first: boolean;
  last: boolean;
  /** Show the sender's name on the first bubble of a group (group chats, mixed senders). */
  showSender?: boolean;
  /** Draws that name in place of plain words. */
  renderSender?: (name: string, message: ChatMessage) => ReactNode;
  channelIcon?: LucideIcon;
  /** Off where only one other ever writes: no face beside its messages, and no room for one. */
  face?: boolean;
  /** Spring in. Off for history that is already there when the thread opens. */
  animateIn?: boolean;
  /** A link led here: a ring shows which message it meant. */
  marked?: boolean;
  /** Urgency of the card, for the ask bubble's edge and badge. */
  tone?: Tone;
  /** Badge text on an ask or a draft. */
  badge?: string;
  /** Fetch the whole text of a message the server cut short. */
  onLoadFull?: (id: string) => Promise<string>;
  /** Replaces the message body: an inline editor for a draft, for example. */
  children?: ReactNode;
  /** Sits under the body, inside the bubble. */
  footer?: ReactNode;
}

/**
 * One message. The agent or the contact sits on the left on a quiet fill with a foot avatar;
 * the operator sits on the right on a soft tint with delivery ticks. An ask spans the column
 * with an urgency edge and never folds. A draft is dashed: written, not sent.
 */
export const ChatBubble = forwardRef<HTMLDivElement, ChatBubbleProps>(function ChatBubble(
  { message, first, last, showSender = false, renderSender, channelIcon, face = true, animateIn = false, marked = false, tone = 'normal', badge, onLoadFull, children, footer },
  ref
) {
  const variant = message.variant ?? 'message';
  const isOut = message.side === 'out';
  // What a card shows by itself looks like an ask, which is what it is to the person.
  const isAsk = variant === 'ask' || variant === 'card';
  const isDraft = variant === 'draft';
  const isNote = variant === 'note';
  const isQueued = isOut && !isDraft && !isNote && message.delivery === 'queued';
  // On the right a name stands only where it is what says that the operator wrote the message.
  const name = message.signed ?? (isOut && !isNote ? null : message.sender);

  const [fullText, setFullText] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  // An ask comes in the words that an answer is for. What was loaded before it became the ask can be older.
  const text = isAsk ? message.text : (fullText ?? message.text);
  // An ask is the thing to read: it never folds. Everything else folds past the line budget.
  const foldable = !isAsk && !isDraft && !children && (Boolean(message.truncated) || exceedsLineBudget(message.text, CLAMP_LINES));
  const folded = foldable && !expanded;

  const toggle = async () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    if (message.truncated && fullText === null && onLoadFull) {
      setLoading(true);
      setLoadFailed(false);
      try {
        setFullText(await onLoadFull(message.id));
      } catch {
        setLoadFailed(true);
      } finally {
        setLoading(false);
      }
    }
    setExpanded(true);
  };

  const [tl, tr, br, bl] = bubbleRadius(message.side, first);
  const clock = localClock(message.sentAt);
  const reactions = message.reactions?.length ? groupReactions(message.reactions) : [];

  return (
    <div
      ref={ref}
      data-chat-row
      data-chat-side={message.side}
      data-chat-variant={variant}
      data-delivery-state={isOut && !isDraft && !isNote ? (isQueued ? 'queued' : 'sent') : undefined}
      data-message-id={message.id}
      data-marked={marked || undefined}
      className={cn(
        'flex items-end gap-2',
        isOut ? 'justify-end pl-8' : 'justify-start',
        first ? 'mt-2.5' : 'mt-0.5',
        reactions.length > 0 && 'mb-2.5'
      )}
    >
      {!isOut && face && (last ? <ChatAvatar name={message.sender} icon={channelIcon} /> : <span className="w-6 shrink-0" aria-hidden />)}
      <div className={cn('flex min-w-0 flex-col', isAsk ? 'flex-1' : isOut ? 'max-w-[min(100%,640px)] items-end' : 'max-w-[min(calc(100%-32px),680px)] items-start')}>
      <motion.div
        data-chat-bubble
        initial={animateIn ? { opacity: 0, y: 8, scale: 0.97 } : false}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={spring.slow}
        style={{
          borderRadius: `${tl}px ${tr}px ${br}px ${bl}px`,
          transformOrigin: isOut ? 'bottom right' : 'bottom left',
          ...(isAsk ? ({ '--ask-edge': `var(--u-${tone === 'ok' || tone === 'brand' || tone === 'neutral' ? 'normal' : tone}-edge)` } as CSSProperties) : null),
        }}
        className={cn(
          'relative min-w-0 px-3.5 py-2.5',
          isAsk
            ? 'w-full border border-[var(--ask-edge)] bg-[var(--surface-raised)] shadow-[0_1px_2px_rgb(17_25_48/0.04)] dark:shadow-none'
            : isDraft
              ? 'max-w-full border border-dashed border-[var(--hairline-strong)] bg-[var(--surface)]'
              : isNote
                ? 'max-w-full border border-dashed border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
                : isQueued
                  ? 'max-w-full border border-dashed border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
                  : isOut
                    ? 'max-w-full border border-[var(--bubble-out-edge)] bg-[var(--bubble-out)]'
                    : 'max-w-full bg-[var(--bubble-in)]',
          isAsk && tone === 'urgent' && 'bg-[image:linear-gradient(var(--u-urgent-wash),var(--u-urgent-wash))]'
        )}
      >
        {(isAsk || isDraft || isNote || (first && (isOut ? message.signed : showSender))) && (
          <div className="mb-1.5 flex items-center gap-2">
            {(isAsk || isDraft || isNote) && badge && (
              <ToneBadge
                tone={isDraft || isNote ? 'neutral' : tone}
                aria-label={isNote ? 'Internal comment' : undefined}
                title={isNote ? 'Internal comment, not sent to contact' : undefined}
              >
                {badge}
              </ToneBadge>
            )}
            {name && (renderSender?.(name, message) ?? (
              <span data-chat-sender className="min-w-0 truncate text-[12px] leading-4 font-semibold text-[var(--ink-secondary)]">
                {name}
              </span>
            ))}
          </div>
        )}

        {children ?? (
          <div className={cn('relative', folded && 'max-h-[294px] overflow-hidden')} data-folded={folded || undefined}>
            <RichContent content={text} asWritten={message.asWritten} />
            {folded && (
              <div
                aria-hidden
                className={cn(
                  'pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-linear-to-b from-transparent',
                  isQueued || isNote
                    ? 'to-[var(--surface-subtle)]'
                    : isOut
                      ? 'to-[var(--bubble-out)]'
                      : 'to-[var(--bubble-in)]'
                )}
              />
            )}
          </div>
        )}

        {foldable && (
          <div className="mt-1 space-y-1">
            {loading && <InlineMediaSkeleton variant="message" label="Loading full message" />}
            <div className="-ml-2 flex items-center gap-2">
              <Button type="button" variant="ghost" size="compact" loading={loading} onClick={() => void toggle()} aria-expanded={expanded} className="px-2">
                {expanded ? 'Show less' : 'Show more'}
              </Button>
              {loadFailed && <span className="text-[11.5px] text-[var(--ink-tertiary)]">Could not load the rest. Showing what arrived.</span>}
            </div>
          </div>
        )}

        {footer}

        {(clock || message.delivery) && (
          <div className="mt-1 flex items-center justify-end gap-1.5 font-mono text-[10.5px] leading-[14px] tabular-nums text-[var(--ink-tertiary)]">
            {clock && <time dateTime={message.sentAt ?? undefined}>{clock}</time>}
            {isQueued ? (
              <span
                data-delivery="queued"
                data-queued-label
                className="inline-flex items-center gap-1 rounded-full bg-[var(--u-high-soft)] px-2 py-0.5 font-sans text-[10.5px] font-medium text-[var(--u-high-ink)]"
              >
                <Clock className="size-2.5" aria-hidden />
                Queued
              </span>
            ) : (
              isOut && !isNote && message.delivery && <DeliveryTicks state={message.delivery} />
            )}
          </div>
        )}
      </motion.div>
      {reactions.length > 0 && (
        <div
          data-message-reactions
          className={cn('relative z-10 -mt-2 flex flex-wrap items-center gap-1', isOut ? 'mr-2 justify-end' : 'ml-2 justify-start')}
        >
          {reactions.map((reaction) => (
            <span
              key={reaction.emoji}
              data-reaction-emoji={reaction.emoji}
              data-reaction-own={reaction.hasOwn || undefined}
              title={reaction.label}
              aria-label={reaction.label}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[12px] leading-none shadow-[0_1px_2px_rgb(17_25_48/0.08)] dark:shadow-none',
                reaction.hasOwn
                  ? 'border-[var(--brand)]/40 bg-[var(--surface-raised)] text-[var(--brand-ink)]'
                  : 'border-[var(--hairline-strong)] bg-[var(--surface-raised)] text-[var(--ink-secondary)]'
              )}
            >
              <span aria-hidden>{reaction.emoji}</span>
              {reaction.count > 1 && <span className="font-mono text-[10.5px] tabular-nums">{reaction.count}</span>}
            </span>
          ))}
        </div>
      )}
      </div>
    </div>
  );
});
