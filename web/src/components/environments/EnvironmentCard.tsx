import { useState } from 'react';
import { ArrowLeft, ExternalLink, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { environmentsApi, openThread, type Source } from '@/lib/environments-api';
import type { InboxCard } from '@/lib/types';

// crypto.randomUUID is unavailable on an HTTP LAN origin.
function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

export function MachineBadge({ item }: { item: object }) {
  const { environmentName, stale } = item as Partial<Source>;
  return environmentName ? <span className="text-xs text-ink-secondary">
    {environmentName}{stale && <strong className="text-[var(--u-high-ink)]"> · Out of date</strong>}
  </span> : null;
}

export function EnvironmentCard({ card, onBack }: { card: Pick<InboxCard, 'id' | 'title' | 'threadLink' | 'body' | 'metadata'>; onBack(): void }) {
  const source = card.metadata.environment as Source;
  const [text, setText] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [state, setState] = useState<'editing' | 'sending' | 'sent' | 'uncertain'>('editing');
  const [error, setError] = useState('');
  const send = async () => {
    if (source.stale || !reviewing || state !== 'editing') return;
    setState('sending');
    try {
      await environmentsApi.reply(source, card.id, text.trim(), newRequestId());
      setState('sent');
    } catch (e) {
      setState('uncertain');
      setError((e as Error).message);
    }
  };
  return <article className="flex flex-1 flex-col gap-5 overflow-y-auto p-6 text-sm text-ink">
    <header className="flex flex-wrap items-center gap-3">
      <button className="-my-3 -ml-3 grid size-11 shrink-0 place-items-center lg:hidden" aria-label="Back to inbox" onClick={onBack}><ArrowLeft size={18} /></button>
      <MachineBadge item={source} />
      {card.threadLink && <a className="ml-auto inline-flex items-center gap-1 text-brand-ink"
        href={openThread(card.threadLink, source)}>Open in T3 <ExternalLink size={14} /></a>}
    </header>
    <h2 className="text-xl font-semibold">{card.title}</h2>
    {source.signIn ? <a className="text-brand-ink" href="?view=settings&tab=connections">Manage connections</a>
      : <div className="max-w-prose whitespace-pre-wrap break-words leading-relaxed">{card.body}</div>}
    {!source.signIn && !source.request && <>
      {source.stale ? <p>Replies are paused until this machine reconnects.</p>
        : source.readOnly ? <p data-read-only>{source.environmentName} can be read, but not answered from here.{' '}
          <a className="text-brand-ink" href="?view=settings&tab=connections">Allow replies in Connections</a></p>
        : state === 'sent' ? <p role="status">Reply sent to {source.environmentName}.</p>
        : state === 'uncertain' ? <p role="alert">{error} Check the thread in T3 before sending again.</p>
        : <div className="mt-auto space-y-3">
          <label className="block font-medium">Reply to {source.environmentName}
            <textarea className="mt-2 block w-full rounded-xl border border-hairline-strong bg-surface p-3 font-normal"
              rows={5} maxLength={64000} value={text} readOnly={reviewing} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            {reviewing ? <>
              <Button type="button" variant="tertiary" disabled={state === 'sending'} onClick={() => setReviewing(false)}>Edit</Button>
              <Button type="button" leadingIcon={Send} loading={state === 'sending'} onClick={send}>Confirm and send</Button>
            </> : <Button type="button" disabled={!text.trim()} onClick={() => setReviewing(true)}>Review reply</Button>}
          </div>
        </div>}
    </>}
  </article>;
}
