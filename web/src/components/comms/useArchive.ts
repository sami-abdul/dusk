import { useState } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { isPendingDraft } from '@/lib/comms';
import { endDraft, keptDrafts } from '@/lib/comms-held-drafts';
import { hasClosedDraft, itemsToArchive, waitingDrafts } from '@/lib/comms-people';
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
  if (!view || view.status !== 'open') return null;
  const { messages, drafts } = itemsToArchive(view.thread);
  if (messages.length + drafts.length === 0) return null;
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
  return {
    busy,
    onAll: () => void putAway([...messages, ...drafts]),
    onDrafts: messages.length > 0 && drafts.length > 0 ? () => void putAway(drafts) : null,
  };
}
