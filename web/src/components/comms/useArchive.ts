import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { isOnItsWay, isPendingDraft } from '@/lib/comms';
import { endDraft, keptDrafts } from '@/lib/comms-held-drafts';
import {
  hasClosedDraft,
  inTab,
  itemsToArchive,
  itemsToDismiss,
  personItemsToDismiss,
  waitingDrafts,
  type ChannelFilter,
  type CommsPerson,
  type PeopleDirectory,
  type PeopleTab,
} from '@/lib/comms-people';
import { isTakenBack, readReplyLock, subscribeReplyLocks } from '@/lib/comms-reply-lock';
import { clearUncertainCommsRevision } from '@/lib/comms-revision';
import { forgetTyped } from '@/lib/comms-typed';
import { errorWords, shortName } from '@/lib/comms-words';
import { sha256Hex } from '@/lib/draft-store';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import type { ArchiveAction, DismissAction } from './ConversationHeader';
import type { OpenView } from './useOpenConversation';

function expectedOf(item: CommsItem) {
  return {
    expectedBodyHash: item.sourceBodyHash ?? sha256Hex(item.fullText),
    expectedEventId: item.sourceMessageId ?? null,
    expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
  };
}

/**
 * Puts the open conversation away, with the drafts in it or only those. The server gets what stood
 * on the screen, so a message that came in meanwhile is never put away unseen.
 */
export function useArchive({ view, onSnapshot, onArchived }: {
  view: OpenView | null;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onArchived: () => void;
}): ArchiveAction | null {
  const [busy, setBusy] = useState(false);
  const open = view && view.status === 'open' ? itemsToArchive(view.thread) : null;
  const held = useSyncExternalStore(
    subscribeReplyLocks,
    () => Boolean(open?.messages.some(({ id, linkedReply }) =>
      (isOnItsWay(linkedReply?.outgoing) && !isTakenBack(linkedReply.outgoing.id)) || Boolean(readReplyLock(id)?.replyId)
    )),
    () => false
  );
  if (!view || !open || open.messages.length + open.drafts.length === 0) return null;
  const { messages, drafts } = open;
  const name = shortName(view.person);

  const putAway = async (items: readonly CommsItem[]) => {
    if (busy) return;
    setBusy(true);
    let done = 0;
    let after: DashboardSnapshot | undefined;
    try {
      for (const item of items) {
        const res = await api.confirmComms(item.id, 'archive', undefined, expectedOf(item));
        clearUncertainCommsRevision(item.workspace, item.id);
        if (isPendingDraft(item)) forgetTyped(item, keptDrafts(waitingDrafts(view.person)));
        endDraft(item.id);
        done += 1;
        after = res.snapshot;
        onSnapshot(after);
      }
      // Another channel, a call, older messages that nobody saw on this page, or a draft that still asks
      const stays = hasClosedDraft(view.thread) ||
        after?.people?.find(({ id }) => id === view.person.id)?.conversations.some(({ archived }) => !archived);
      if (items.every(isPendingDraft)) toast('Draft put away', { description: `Nothing was sent to ${name}.` });
      else toast('Archived', { description: stays ? `Everything else with ${name} stays under All.` : `${name} comes back with the next message.` });
      onArchived();
    } catch (error) {
      toast.error(done > 0 ? 'Only a part was archived' : 'Not archived', { description: errorWords(error) });
    } finally {
      setBusy(false);
    }
  };
  const explainHeld = () =>
    void toast('Your reply is still on its way', { description: 'Archive the conversation once it is out, or take the reply back first.' });
  return {
    busy,
    held,
    onAll: held ? explainHeld : () => void putAway([...messages, ...drafts]),
    onDrafts: messages.length > 0 && drafts.length > 0 ? () => void putAway(drafts) : null,
  };
}

const ROW_DISMISS_COOLDOWN_MS = 500;

/**
 * Dismisses waiting conversations from "Waiting on you" while keeping them under All and leaving
 * drafts alone. Sends the last seen event so a newly arrived message is never dismissed unseen,
 * and offers Undo on the toast.
 */
export function useDismiss({ view, directory, tab = 'waiting_on_you', group, channel, onSnapshot, onDismissed }: {
  view: OpenView | null;
  directory: PeopleDirectory;
  tab?: PeopleTab;
  group: string;
  channel: ChannelFilter;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onDismissed: () => void;
}): {
  conversation: DismissAction | null;
  dismissPerson: (person: CommsPerson) => void;
  /** Row click handler with a short cooldown so a second press cannot dismiss the row that shifts under the pointer. */
  dismissRow: (person: CommsPerson) => void;
  canDismissPerson: (person: CommsPerson) => boolean;
  isBusy: (personId: string) => boolean;
} {
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const busyRef = useRef(new Set<string>());
  const rowCooldownUntilRef = useRef(0);
  const setBusy = useCallback((personId: string, on: boolean) => {
    if (on) busyRef.current.add(personId);
    else busyRef.current.delete(personId);
    setBusyIds(new Set(busyRef.current));
  }, []);

  const restore = useCallback(async (items: readonly CommsItem[]) => {
    let putBack = 0;
    const failed: CommsItem[] = [];
    let firstError: unknown = null;
    for (const item of items) {
      try {
        const res = await api.confirmComms(item.id, 'undismiss', undefined, {
          expectedEventId: item.sourceMessageId ?? null,
          expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
        });
        putBack += 1;
        onSnapshot(res.snapshot);
      } catch (error) {
        if (firstError === null) firstError = error;
        failed.push(item);
      }
    }
    if (failed.length > 0) {
      let retrying = false;
      toast.error(putBack > 0 ? 'Only a part was put back' : 'Could not undo', {
        description: errorWords(firstError),
        action: {
          label: 'Try again',
          onAction: () => {
            if (retrying) return;
            retrying = true;
            void restore(failed);
          },
        },
      });
    }
  }, [onSnapshot]);

  const dismissItems = useCallback(async (person: CommsPerson, items: readonly CommsItem[], isOpenPerson: boolean, fromRow = false) => {
    if (items.length === 0 || busyRef.current.has(person.id)) return;
    if (fromRow && Date.now() < rowCooldownUntilRef.current) return;
    setBusy(person.id, true);
    const done: CommsItem[] = [];
    let after: DashboardSnapshot | undefined;
    const name = shortName(person);
    let undoStarted = false;
    const undo = () => {
      if (undoStarted) return;
      undoStarted = true;
      void restore(done);
    };
    try {
      for (const item of items) {
        const res = await api.confirmComms(item.id, 'dismiss', undefined, expectedOf(item));
        done.push(item);
        after = res.snapshot;
        onSnapshot(after);
      }
      const afterPerson = after?.people?.find(({ id }) => id === person.id) ??
        after?.people?.find(({ conversations }) => conversations.some(({ itemId }) => done.some((d) => d.id === itemId)));
      const stillWaitsElsewhere = Boolean(afterPerson && afterPerson.next === 'you');
      const stillWaitsHere = Boolean(afterPerson && inTab(afterPerson, 'waiting_on_you', directory.inNeedsYou, channel, group));
      if (fromRow && tab === 'waiting_on_you' && done.length > 0 && !stillWaitsHere) {
        rowCooldownUntilRef.current = Date.now() + ROW_DISMISS_COOLDOWN_MS;
      }
      toast('Dismissed', {
        description: stillWaitsElsewhere
          ? `${name} still waits on another channel.`
          : `${name} stays under All and comes back with the next message.`,
        action: { label: 'Undo', onAction: undo },
      });
      if (isOpenPerson && !stillWaitsHere) onDismissed();
    } catch (error) {
      if (done.length > 0) {
        toast.error('Only a part was dismissed', {
          description: errorWords(error),
          action: { label: 'Undo', onAction: undo },
        });
      } else {
        toast.error('Not dismissed', { description: errorWords(error) });
      }
    } finally {
      setBusy(person.id, false);
    }
  }, [setBusy, onSnapshot, restore, directory.inNeedsYou, tab, channel, group, onDismissed]);

  const openItems = view && view.status === 'open' ? itemsToDismiss(view.thread) : [];
  const conversation: DismissAction | null = view && openItems.length > 0
    ? {
        busy: busyIds.has(view.person.id),
        onDismiss: () => void dismissItems(view.person, openItems, true),
      }
    : null;

  const canDismissPerson = useCallback(
    (person: CommsPerson) => personItemsToDismiss(person, directory.items, group, channel).length > 0,
    [directory.items, group, channel]
  );

  const dismissPerson = useCallback((person: CommsPerson) => {
    const items = personItemsToDismiss(person, directory.items, group, channel);
    void dismissItems(person, items, view?.person.id === person.id, false);
  }, [directory.items, group, channel, dismissItems, view?.person.id]);

  const dismissRow = useCallback((person: CommsPerson) => {
    const items = personItemsToDismiss(person, directory.items, group, channel);
    void dismissItems(person, items, view?.person.id === person.id, true);
  }, [directory.items, group, channel, dismissItems, view?.person.id]);

  const isBusy = useCallback((personId: string) => busyIds.has(personId), [busyIds]);

  return { conversation, dismissPerson, dismissRow, canDismissPerson, isBusy };
}
