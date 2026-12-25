import { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { SteadyBox } from '@/components/SteadyBox';
import { Tooltip } from '@/components/ui/tooltip';
import {
  answeredFromHereAt,
  hasClosedDraft,
  needsNames,
  ownMessageIds,
  threadMessages,
  withSentReplies,
  type CommsPerson,
  type CommsThread,
  type KeptReply,
  type SentReply,
} from '@/lib/comms-people';
import { onChannel, shortName, standingOf } from '@/lib/comms-words';
import type { CommsMessage, DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';
import { channelIcon } from './channels';
import { Composer } from './Composer';
import { Button, useFingers } from './controls';
import { ChannelTabs, ConversationHeader, StatusLine, type ArchiveAction, type DismissAction } from './ConversationHeader';
import { ConversationHistory, type MessageTarget } from './ConversationHistory';
import type { SayWhose } from './SenderName';
import type { CommsLayout } from './useCommsLayout';
import type { OpenView } from './useOpenConversation';
import type { ReadState } from './useStoredItems';

export interface ConversationColumnProps {
  view: OpenView;
  layout: CommsLayout;
  /** The group it stands in, while the list mixes groups. */
  groupLabel: string | null;
  facts: string | null;
  place: number;
  total: number;
  canStep: { prev: boolean; next: boolean };
  onStep: (by: 1 | -1) => void;
  onBack: (() => void) | null;
  onAbout: (() => void) | null;
  aboutOpen: boolean;
  onOpenThread: (thread: CommsThread) => void;
  archive: ArchiveAction | null;
  dismiss?: DismissAction | null;
  nowMs: number;
  offline: boolean;
  /** Changes with every sync. */
  stamp: string;
  read: ReadState;
  onReadAgain: () => void;
  onReadEarlier: (() => void) | null;
  onSayWhose: SayWhose;
  /** Replies that went out from this page into this conversation. */
  replies: readonly KeptReply[];
  target: MessageTarget | null;
  onTargetDone: (found: boolean) => void;
  wanted: { itemId: string; nonce: number } | null;
  /** Who comes next, and whether they open after a send. */
  next: CommsPerson | null;
  thenNext: boolean;
  onThenNext: (on: boolean) => void;
  onOpenPerson: (person: CommsPerson) => void;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onConfirmed: () => void;
  onSentReply: (reply: KeptReply) => void;
  onUnsaved: (unsaved: boolean) => void;
}

const EMPTY: ReadonlySet<string> = new Set();

/** The middle column: who, where things stand, what was said, and the way to answer. */
export function ConversationColumn({
  view, layout, groupLabel, facts, place, total, canStep, onStep, onBack, onAbout, aboutOpen, onOpenThread, archive, dismiss,
  nowMs, offline, stamp, read, onReadAgain, onReadEarlier, onSayWhose, replies, target, onTargetDone, wanted,
  next, thenNext, onThenNext, onOpenPerson, onSnapshot, onConfirmed, onSentReply, onUnsaved,
}: ConversationColumnProps) {
  const { person, thread, threads, status } = view;
  const compact = layout === 'phone';
  const name = shortName(person);
  const stored = useMemo(() => threadMessages(thread), [thread]);
  const messages = useMemo(() => withSentReplies(stored, replies), [stored, replies]);
  const named = useMemo(() => needsNames(person, thread, stored), [person, thread, stored]);
  const { shortened, olderElsewhere } = useMemo(() => {
    const own = thread.entries.flatMap(({ item }) => item?.messages ?? []);
    const cut = own.filter((message) => message.truncated).map((message) => message.id);
    return {
      shortened: cut.length > 0 ? new Set(cut) : EMPTY,
      olderElsewhere: own.some((message) => (message as CommsMessage & { earlierMessagesOmitted?: boolean }).earlierMessagesOmitted),
    };
  }, [thread]);

  const answeredAt = useMemo(() => answeredFromHereAt(thread, replies), [thread, replies]);
  const standing = standingOf(person, thread, nowMs, { status, answeredAt });
  const elsewhere = standing.turn === 'you' ? undefined : threads.find((other) => other.key !== thread.key && other.next === 'you');
  const fingers = useFingers();
  // The button is taller than the line it stands beside
  const aside = fingers ? '-my-2.5 -mr-2' : undefined;
  const dismissButton = standing.turn === 'you' && dismiss ? (
    <Tooltip content="Dismiss from Waiting on you" shortcut="E">
      <Button
        type="button"
        variant="secondary"
        data-comms-dismiss="conversation"
        loading={dismiss.busy}
        disabled={dismiss.busy}
        className={cn('shrink-0', !fingers && '-my-1')}
        onClick={dismiss.onDismiss}
      >
        Dismiss
      </Button>
    </Tooltip>
  ) : null;
  const action = dismissButton ?? (elsewhere ? (
    <Button type="button" variant="ghost" trailingIcon={ArrowRight} data-waits-elsewhere className={aside} onClick={() => onOpenThread(elsewhere)}>
      {`${name} waits ${onChannel(elsewhere.channel)}`}
    </Button>
  ) : next && (place < 0 || status !== 'open' || (answeredAt !== null && thread.drafts.length === 0)) ? (
    <Button type="button" variant="ghost" trailingIcon={ArrowRight} data-open-next className={aside} onClick={() => onOpenPerson(next)}>
      {`Next: ${shortName(next)}`}
    </Button>
  ) : null);

  const threadLink = thread.drafts[0]?.item?.threadLink ?? [...thread.entries].reverse().find(({ item }) => item?.threadLink)?.item?.threadLink ?? null;

  return (
    <>
      <ConversationHeader
        person={person}
        groupLabel={groupLabel}
        facts={facts}
        layout={layout}
        place={place}
        total={total}
        canStep={canStep}
        onStep={onStep}
        onBack={onBack}
        onAbout={onAbout}
        aboutOpen={aboutOpen}
        threadLink={threadLink}
        archive={archive}
      />
      {/* Side by side where the phone lies on its side, away while its keyboard is up as well */}
      <div className={compact ? 'shrink-0 border-[var(--hairline)] low:sm:flex low:sm:items-center low:sm:border-b flat:hidden' : 'contents'}>
        <ChannelTabs threads={threads} open={thread} nowMs={nowMs} onOpen={onOpenThread} compact={compact} />
        <StatusLine standing={standing} action={action} compact={compact} />
      </div>
      <ConversationHistory
        key={thread.key}
        messages={messages}
        named={named}
        onSayWhose={onSayWhose}
        shortened={shortened}
        olderElsewhere={olderElsewhere}
        onReadEarlier={onReadEarlier}
        channel={thread.channel}
        channelIcon={channelIcon(thread.channel)}
        nowMs={nowMs}
        target={target}
        onTargetDone={onTargetDone}
        state={read}
        onRetry={onReadAgain}
        emptyLine={
          thread.entries.length === 0 && thread.drafts.length > 0
            ? `No messages with ${name} ${onChannel(thread.channel)} yet.${status === 'open' && !hasClosedDraft(thread) ? ' The draft below starts the conversation.' : ''}`
            : 'No messages are stored for this conversation.'
        }
      />
      <div
        data-comms-dock
        // It may take all the room there is, and scrolls when that is not enough
        className={cn(
          'min-h-0 overflow-y-auto overscroll-contain pt-1',
          compact ? 'px-2.5 pb-[max(10px,env(safe-area-inset-bottom))] low:pb-[max(6px,env(safe-area-inset-bottom))]' : 'px-5 pb-4'
        )}
      >
        <div className="mx-auto w-full max-w-[760px]">
          <SteadyBox key={`${person.workspace}:${thread.key}`}>
            <Composer
              person={person}
              threads={view.threads}
              thread={thread}
              status={status}
              wanted={wanted}
              answeredAt={answeredAt}
              offline={offline}
              nowMs={nowMs}
              stamp={stamp}
              next={next}
              thenNext={thenNext}
              onThenNext={onThenNext}
              onSnapshot={onSnapshot}
              onConfirmed={onConfirmed}
              onSentReply={(reply: SentReply) => onSentReply({ ...reply, before: ownMessageIds(stored) })}
              onUnsaved={onUnsaved}
            />
          </SteadyBox>
        </div>
      </div>
    </>
  );
}
