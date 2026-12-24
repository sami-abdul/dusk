import { useState, useSyncExternalStore } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { isOnItsWay, isPendingDraft } from '@/lib/comms';
import { endDraft, keptDrafts } from '@/lib/comms-held-drafts';
import { hasClosedDraft, itemsToArchive, waitingDrafts } from '@/lib/comms-people';
import { isTakenBack, readReplyLock, subscribeReplyLocks } from '@/lib/comms-reply-lock';
import { clearUncertainCommsRevision } from '@/lib/comms-revision';
import { forgetTyped } from '@/lib/comms-typed';
import { errorWords, shortName } from '@/lib/comms-words';
import { sha256Hex } from '@/lib/draft-store';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import type { ArchiveAction } from './ConversationHeader';
import type { OpenView } from './useOpenConversation';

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
        const res = await api.confirmComms(item.id, 'archive', undefined, {
          expectedBodyHash: sha256Hex(item.fullText),
          expectedEventId: item.sourceMessageId ?? null,
          expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
        });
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
