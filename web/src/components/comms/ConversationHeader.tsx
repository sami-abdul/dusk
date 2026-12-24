import { useMemo, type ReactNode } from 'react';
import { Archive, ArrowLeft, ChevronDown, ChevronRight, ChevronUp, ExternalLink, PanelRight } from 'lucide-react';
import { MenuContent } from '@/components/Menu';
import { DropdownLabel, DropdownTrigger } from '@/components/ui/dropdown';
import { Tabs } from '@/components/ui/tabs';
import { Tooltip, TooltipGroup } from '@/components/ui/tooltip';
import { hasClosedDraft, timeOf, type CommsPerson, type CommsThread } from '@/lib/comms-people';
import { shortAge, shortName, type Standing } from '@/lib/comms-words';
import type { IconComponent } from '@/lib/icon-context';
import { useOpenInT3 } from '@/lib/open-in-t3';
import { cn } from '@/lib/utils';
import { channelMark } from './channels';
import { Button, Menu, MenuItem, TabsItem, useFingers, useTabSize } from './controls';
import type { CommsLayout } from './useCommsLayout';

/** The channel's mark with a dot when someone waits there, or a closed draft asks. */
const dotted = new Map<IconComponent, IconComponent>();
function withDot(Icon: IconComponent): IconComponent {
  let marked = dotted.get(Icon);
  if (!marked) {
    marked = function WaitingIcon(props) {
      return (
        <span className="relative inline-flex">
          <Icon {...props} />
          <span data-waits className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-[var(--brand)] shadow-[0_0_0_1.5px_var(--surface)]" />
        </span>
      );
    };
    dotted.set(Icon, marked);
  }
  return marked;
}

export interface ArchiveAction {
  /** Puts the conversation away, and the drafts that wait in it. */
  onAll: () => void;
  /** Puts only the drafts away. Null when there is nothing else to tell apart. */
  onDrafts: (() => void) | null;
  busy: boolean;
  /** A reply in this conversation is still on its way, so it cannot be archived yet. */
  held: boolean;
}

export interface DismissAction {
  /** Clears waiting conversations from "Waiting on you" without archiving them or touching drafts. */
  onDismiss: () => void;
  busy: boolean;
}

export interface ConversationHeaderProps {
  person: CommsPerson;
  groupLabel: string | null;
  /** Facts in one line, for layouts where the panel is folded away. */
  facts: string | null;
  layout: CommsLayout;
  place: number;
  total: number;
  canStep: { prev: boolean; next: boolean };
  onStep: (by: 1 | -1) => void;
  /** Goes back to the list, where one column shows at a time. */
  onBack: (() => void) | null;
  onAbout: (() => void) | null;
  aboutOpen: boolean;
  threadLink: string | null;
  archive: ArchiveAction | null;
}

/** One press archives. With a draft in the conversation it asks what goes. */
function ArchiveButton({ archive }: { archive: ArchiveAction }) {
  const held = archive.held && !archive.onDrafts;
  const button = (
    <Button
      type="button"
      size="icon-compact"
      variant="ghost"
      aria-label="Archive this conversation"
      aria-disabled={held || undefined}
      className={held ? 'aria-disabled:cursor-default aria-disabled:opacity-60' : undefined}
      data-archive
      loading={archive.busy}
      disabled={archive.busy}
      onClick={archive.onDrafts ? undefined : archive.onAll}
    >
      <Archive />
    </Button>
  );
  if (!archive.onDrafts) {
    return <Tooltip content={archive.held ? 'You can archive this once your reply is out' : 'Archive this conversation'}>{button}</Tooltip>;
  }
  return (
    <Menu>
      <DropdownTrigger render={button} />
      <MenuContent align="end" className="w-60" collisionPadding={12}>
        <MenuItem index={0} label="Archive with its draft" onSelect={archive.onAll} />
        <MenuItem index={1} label="Put only the draft away" onSelect={archive.onDrafts} />
      </MenuContent>
    </Menu>
  );
}

function PlaceLabel({ place, total, className }: { place: number; total: number; className?: string }) {
  if (total === 0 || place < 0) return null;
  return <span data-place className={cn('shrink-0 text-[12px] leading-[16px] tabular-nums text-[var(--ink-tertiary)]', className)}>{`${place + 1} of ${total}`}</span>;
}

/** On a tablet the buttons are wide. Where the row is short, the name comes before these words. */
const YIELDS = '@max-[540px]:hidden';

/** Who this is, where they stand in the list, and what can be done with the conversation. */
export function ConversationHeader({
  person, groupLabel, facts, layout, place, total, canStep, onStep, onBack, onAbout, aboutOpen, threadLink, archive,
}: ConversationHeaderProps) {
  const phone = layout === 'phone';
  const yields = useFingers() ? YIELDS : undefined;
  const { link } = useOpenInT3()(threadLink);
  const line = [groupLabel, person.kind === 'group' ? 'Group chat' : null, facts].filter(Boolean).join(' · ');
  const back = onBack && (
    <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to the list" data-comms-back className={phone ? undefined : 'mt-px -ml-1.5'} onClick={onBack}>
      <ArrowLeft />
    </Button>
  );
  // Four buttons share the row with the name
  const narrow = phone ? 'w-10' : undefined;
  const steps = (
    <>
      <Tooltip content="Previous person" shortcut="K">
        <Button type="button" size="icon-compact" variant="ghost" aria-label="Previous person" data-step="prev" className={narrow} disabled={!canStep.prev} onClick={() => onStep(-1)}>
          <ChevronUp />
        </Button>
      </Tooltip>
      <Tooltip content="Next person" shortcut="J">
        <Button type="button" size="icon-compact" variant="ghost" aria-label="Next person" data-step="next" className={narrow} disabled={!canStep.next} onClick={() => onStep(1)}>
          <ChevronDown />
        </Button>
      </Tooltip>
    </>
  );

  if (phone) {
    // The name is the way to the panel, as in the messengers people know
    return (
      <header data-conversation-header className="flex h-14 shrink-0 items-center gap-0.5 px-1.5 low:h-12 flat:hidden">
        {back}
        <button
          type="button"
          onClick={onAbout ?? undefined}
          disabled={!onAbout}
          aria-haspopup="dialog"
          aria-expanded={aboutOpen}
          aria-label={`About ${person.name}`}
          data-open-about
          className="min-w-0 flex-1 rounded-lg px-1.5 py-1 text-left outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate text-[17px] leading-[22px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 640' }}>{person.name}</span>
            <PlaceLabel place={place} total={total} />
          </span>
          <span className="flex items-center gap-0.5 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">
            <span className="truncate">{line || `About ${shortName(person)}`}</span>
            <ChevronRight className="size-3 shrink-0" aria-hidden />
          </span>
        </button>
        <TooltipGroup>
          {steps}
          {archive && <ArchiveButton archive={archive} />}
        </TooltipGroup>
      </header>
    );
  }

  return (
    <header data-conversation-header className="@container flex shrink-0 items-start gap-2 px-5 pt-3.5 pb-1.5">
      {back}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h2
            title={person.name}
            className="min-w-0 truncate text-[22px] leading-[30px] tracking-[-0.012em] text-[var(--ink)]"
            style={{ fontVariationSettings: '"wght" 640' }}
          >
            {person.name}
          </h2>
          <PlaceLabel place={place} total={total} className={yields} />
        </div>
        {line && <p className="truncate text-[12px] leading-[17px] text-[var(--ink-tertiary)]">{line}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-0.5 pt-px">
        <TooltipGroup>
          {steps}
          {link && (
            <Tooltip content="Open the thread in T3">
              <Button asChild size="icon-compact" variant="ghost" aria-label="Open the thread in T3">
                <a {...link}><ExternalLink /></a>
              </Button>
            </Tooltip>
          )}
          {archive && <ArchiveButton archive={archive} />}
        </TooltipGroup>
        {onAbout && (
          <Button type="button" size="compact" variant="ghost" leadingIcon={PanelRight} aria-haspopup="dialog" aria-expanded={aboutOpen} aria-label={`About ${shortName(person)}`} data-open-about onClick={onAbout}>
            About<span className={yields}>{` ${shortName(person)}`}</span>
          </Button>
        )}
      </div>
    </header>
  );
}

const newestFirst = (a: CommsThread, b: CommsThread) => timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt);

/** One tab per channel, and a menu for the conversations of a channel that has several. */
export function ChannelTabs({ threads, open, nowMs, onOpen, compact }: {
  threads: readonly CommsThread[];
  open: CommsThread;
  nowMs: number;
  onOpen: (thread: CommsThread) => void;
  compact: boolean;
}) {
  const channels = useMemo(() => {
    const byChannel = new Map<string, CommsThread[]>();
    for (const thread of threads) byChannel.set(thread.channel, [...(byChannel.get(thread.channel) ?? []), thread]);
    return [...byChannel.entries()].map(([channel, list]) => ({ channel, list }));
  }, [threads]);
  const at = channels.findIndex(({ list }) => list.some(({ key }) => key === open.key));
  const siblings = [...(channels[at]?.list ?? [])].sort(newestFirst);
  const tabSize = useTabSize();
  if (channels.length < 2 && siblings.length < 2) return null;

  const nameOf = (thread: CommsThread) => thread.subject ?? (thread.entries.length === 0 ? 'New conversation' : 'No subject');
  const askOf = (thread: CommsThread) => (thread.next === 'you' ? 'Your turn' : hasClosedDraft(thread) ? 'Sent?' : null);
  return (
    // The row scrolls sideways, so it cuts off what reaches past it: the room above is part of each tab's target
    <div data-channel-tabs className={cn('flex shrink-0 items-center gap-2', compact ? 'scrollbar-hide -mt-1 overflow-x-auto px-3 pt-1 pb-1 low:-mt-0.5 low:sm:pr-0' : 'px-4 pb-1 sm:px-5')}>
      {channels.length > 1 && (
        <Tabs
          size={tabSize}
          aria-label="Channels"
          idPrefix="comms-channel"
          selectedIndex={Math.max(0, at)}
          onSelect={(index) => {
            const list = channels[index]?.list ?? [];
            const target = list.find(({ next }) => next === 'you') ?? list.find(({ drafts }) => drafts.length > 0) ?? [...list].sort(newestFirst)[0];
            if (target && !list.some(({ key }) => key === open.key)) onOpen(target);
          }}
          className="-ml-1"
        >
          {channels.map(({ channel, list }, index) => (
            <TabsItem
              key={channel}
              index={index}
              label={channel}
              data-channel={channel}
              icon={list.some(askOf) ? withDot(channelMark(channel)) : channelMark(channel)}
            />
          ))}
        </Tabs>
      )}
      {siblings.length > 1 && (
        <Menu>
          <DropdownTrigger
            render={
              <Button type="button" variant="ghost" trailingIcon={ChevronDown} data-thread-menu={siblings.length} className="min-w-0 shrink">
                <span className="max-w-[260px] truncate">{nameOf(open)}</span>
              </Button>
            }
          />
          <MenuContent align="start" className="w-80 max-w-[calc(100vw-24px)]" collisionPadding={12} checkedIndex={siblings.findIndex(({ key }) => key === open.key)}>
            <DropdownLabel>{`${siblings.length} conversations`}</DropdownLabel>
            {siblings.map((thread, index) => (
              <MenuItem
                key={thread.key}
                index={index}
                label={`${nameOf(thread)} · ${askOf(thread) ?? shortAge(thread.lastActivityAt, nowMs)}`}
                checked={thread.key === open.key}
                onSelect={() => onOpen(thread)}
              />
            ))}
          </MenuContent>
        </Menu>
      )}
    </div>
  );
}

const DOT = {
  you: 'bg-[var(--brand)]',
  draft: 'bg-[var(--u-high)]',
  them: 'bg-[var(--hairline-strong)]',
  none: 'bg-[var(--hairline-strong)]',
} as const;

/** Whose turn it is, in one line, and a way on when they wait somewhere else or the conversation closed. */
export function StatusLine({ standing, action, compact }: { standing: Standing; action?: ReactNode; compact: boolean }) {
  return (
    <div
      data-standing={standing.turn}
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--hairline)] text-[13px] leading-[19px]',
        compact ? 'px-3 pt-1 pb-2 low:sm:flex-1 low:sm:border-b-0' : 'px-4 pt-1.5 pb-3 sm:px-5'
      )}
    >
      <p className="flex min-w-0 flex-1 items-start gap-2 text-[var(--ink-secondary)]">
        <span aria-hidden className={cn('mt-[5px] size-[7px] shrink-0 rounded-full', DOT[standing.turn])} />
        <span className="min-w-0">
          <span className="text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>{standing.lead}.</span> {standing.detail}
        </span>
      </p>
      {action}
    </div>
  );
}
