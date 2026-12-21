import { useState } from 'react';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { connectorsApi } from '@/lib/connectors-api';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';

export function LinkedReply({ item, onSnapshot }: {
  item: CommsItem;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
}) {
  const [body, setBody] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const target = item.linkedReply!;
  const draft = target.connectorId === 'outlook-zoho';
  const payload = { commsId: item.id, recipient: target.recipient, subject: target.subject, body };
  const review = async () => {
    setBusy(true);
    try {
      const issued = await connectorsApi.reviewReply(target.connectorId, payload);
      setToken(issued.confirmationToken);
    } catch (error) {
      toast.error('Could not prepare the reply', { description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    try {
      const result = await connectorsApi.confirmReply(target.connectorId, payload, token);
      if (draft ? !result.draftSaved : !result.sent) throw new Error('Check the conversation before trying again.');
      setDone(true);
      toast.success(draft ? 'Draft saved in Outlook' : 'Reply sent');
      void api.getSnapshot().then(onSnapshot).catch(() => undefined);
    } catch (error) {
      setToken('');
      toast.error('Could not confirm the reply', { description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (draft && (done || target.draftSaved)) return <p>Draft saved in Outlook. Open Outlook to send it.</p>;
  if (done) return <p>Reply sent</p>;
  return (
    <div data-linked-reply className="space-y-2 text-[13px] text-[var(--ink)]">
      <p className="break-words text-[var(--ink-secondary)]">
        {target.from && <>From {target.from} · </>}
        {item.channel} · To {target.recipient} · {target.subject}
      </p>
      {token ? (
        <>
          <p className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{body}</p>
          <div className="flex items-center justify-end gap-3">
            <Button size="compact" variant="ghost" disabled={busy} onClick={() => setToken('')}>Edit</Button>
            <div className="w-[232px] max-w-full">
              <GlassSlideToConfirm size="sm" onConfirm={confirm} pendingLabel={draft ? 'Saving' : 'Sending'}
                successLabel={draft ? 'Draft saved' : 'Sent'}>
                {draft ? 'Slide to save draft' : 'Slide to send'}
              </GlassSlideToConfirm>
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-end justify-end gap-2">
          <textarea aria-label="Reply" placeholder="Write a reply" rows={2} disabled={busy}
            maxLength={item.channel === 'Slack' ? 4000 : 50000}
            className="min-w-[180px] flex-1 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-2"
            value={body} onChange={event => setBody(event.target.value)} />
          <Button size="compact" variant="secondary" disabled={!body.trim() || busy} onClick={review}>
            {draft ? 'Review Outlook draft' : 'Review reply'}
          </Button>
        </div>
      )}
    </div>
  );
}
