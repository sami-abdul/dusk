import { BRAND } from '@dusk/shared';
import type { WhatsAppChat, WhatsAppSelection, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { ExternalLink, MessageCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { useAgainWhenBack } from '@/lib/away';
import { cn } from '@/lib/utils';
import { whatsappApi, type WhatsAppApi } from '@/lib/whatsapp-api';

export interface WhatsAppConnectPanelProps {
  /** Replaced in tests. */
  api?: WhatsAppApi;
  /** Runs after the user saved a choice of chats, for a setup screen that moves on. */
  onSaved?: (status: WhatsAppStatusResponse) => void;
  /** Called with every status the panel shows, after Connect, Try again, Save or Disconnect. */
  onStatus?: (status: WhatsAppStatusResponse) => void;
  /** A state already known, such as in a render test. The panel then does not ask the server first. */
  initialStatus?: WhatsAppStatusResponse | null;
  initialChats?: WhatsAppChat[] | null;
  className?: string;
}

function sameSelection(a: WhatsAppSelection, b: WhatsAppSelection): boolean {
  if (a.allChats !== b.allChats) return false;
  if (a.allChats) return true;
  const left = new Set(a.chatIds);
  return a.chatIds.length === b.chatIds.length && b.chatIds.every((id) => left.has(id));
}

function lastActive(chat: WhatsAppChat): string | null {
  if (!chat.lastMessageAt) return null;
  const date = new Date(chat.lastMessageAt);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * WhatsApp on the Mac: connect with the user's permission, grant Full Disk Access when macOS asks,
 * then choose the chats the inbox reads. Shown in Settings, Connectors, and meant for setup's
 * Connect action too. Nothing here sends a message.
 */
export function WhatsAppConnectPanel({
  api = whatsappApi,
  onSaved,
  onStatus,
  initialStatus = null,
  initialChats = null,
  className,
}: WhatsAppConnectPanelProps) {
  const [status, setStatus] = useState<WhatsAppStatusResponse | null>(initialStatus);
  const [chats, setChats] = useState<WhatsAppChat[] | null>(initialChats);
  const [draft, setDraft] = useState<WhatsAppSelection>(initialStatus?.selection ?? { allChats: false, chatIds: [] });
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<null | 'connect' | 'refresh' | 'save' | 'disconnect'>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback(
    async (next: WhatsAppStatusResponse) => {
      setStatus(next);
      setDraft(next.selection);
      if (next.state !== 'ready') {
        setChats(null);
        return;
      }
      const listed = await api.chats();
      setStatus(listed.status);
      setChats(listed.chats);
    },
    [api]
  );

  const run = useCallback(
    async (kind: NonNullable<typeof busy>, action: () => Promise<WhatsAppStatusResponse>) => {
      setBusy(kind);
      setError(null);
      try {
        await apply(await action());
      } catch (err) {
        setError((err as Error).message || 'Try again in a moment.');
      } finally {
        setBusy(null);
      }
    },
    [apply]
  );

  useEffect(() => {
    if (status) onStatus?.(status);
  }, [status, onStatus]);

  const known = initialStatus !== null;
  useEffect(() => {
    if (!known) void run('refresh', api.status);
  }, [api, run, known]);
  const unread = !status || (status.state === 'ready' && !chats);
  useAgainWhenBack(error !== null && unread, () => void run('refresh', api.status));

  const visibleChats = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!chats) return [];
    return needle ? chats.filter((chat) => chat.name.toLowerCase().includes(needle)) : chats;
  }, [chats, query]);

  const chosen = new Set(draft.chatIds);
  const changed = status ? !sameSelection(draft, status.selection) : false;
  const chosenCount = draft.allChats ? (chats?.length ?? 0) : draft.chatIds.length;

  const toggle = (id: string) =>
    setDraft((prev) => {
      if (prev.allChats) {
        return { allChats: false, chatIds: (chats ?? []).map((chat) => chat.id).filter((chatId) => chatId !== id) };
      }
      const next = new Set(prev.chatIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { allChats: false, chatIds: [...next] };
    });

  const save = () =>
    run('save', async () => {
      const saved = await api.saveSelection(draft);
      toast.success('WhatsApp chats saved', {
        description: draft.allChats ? 'Every chat, including new ones.' : `${draft.chatIds.length} chosen.`,
      });
      onSaved?.(saved);
      return saved;
    });

  const disconnect = () =>
    run('disconnect', async () => {
      const after = await api.disconnect();
      toast.success('WhatsApp disconnected', { description: 'Its chats were removed from Comms.' });
      return after;
    });

  const tryAgain = (
    <Button
      type="button"
      size="compact"
      variant="secondary"
      leadingIcon={RefreshCw}
      loading={busy === 'refresh'}
      disabled={busy !== null}
      onClick={() => void run('refresh', api.status)}
    >
      Try again
    </Button>
  );

  const disconnectButton = (
    <Button
      type="button"
      size="compact"
      variant="ghost"
      loading={busy === 'disconnect'}
      disabled={busy !== null}
      onClick={() => void disconnect()}
    >
      Disconnect WhatsApp
    </Button>
  );

  return (
    <section
      data-whatsapp-panel
      data-state={status?.state ?? 'loading'}
      className={cn('space-y-3 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-4', className)}
    >
      <div className="flex items-start gap-2.5">
        <MessageCircle size={16} className="mt-0.5 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-[13.5px] font-semibold text-[var(--ink)]">WhatsApp on this Mac</h3>
          <p data-whatsapp-message className="text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
            {status?.message ?? 'Checking WhatsApp on this Mac.'}
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-[12.5px] text-[var(--u-urgent-ink)]">
          {error}
        </p>
      )}

      {status?.state === 'not_connected' && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="compact"
            variant="primary"
            data-whatsapp-connect
            loading={busy === 'connect'}
            disabled={busy !== null}
            onClick={() => void run('connect', api.connect)}
          >
            Connect WhatsApp
          </Button>
          <span className="text-[12px] text-[var(--ink-tertiary)]">
            {`${BRAND.name} reads only the chats you choose next. Replies open in WhatsApp for you to send.`}
          </span>
        </div>
      )}

      {status?.state === 'not_installed' && (
        <div className="flex gap-2">
          {tryAgain}
          {status.connected && disconnectButton}
        </div>
      )}

      {status?.state === 'needs_full_disk_access' && status.fullDiskAccess && (
        <div data-whatsapp-fda className="space-y-2.5">
          <ol className="list-decimal space-y-1 pl-5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
            {status.fullDiskAccess.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild size="compact" variant="secondary" trailingIcon={ExternalLink}>
              <a href={status.fullDiskAccess.settingsUrl}>Open Full Disk Access settings</a>
            </Button>
            {tryAgain}
            {status.connected && disconnectButton}
          </div>
        </div>
      )}

      {(status?.state === 'schema_mismatch' || status?.state === 'unreadable') && (
        <div className="flex flex-wrap gap-2">
          {tryAgain}
          {disconnectButton}
        </div>
      )}

      {status?.state === 'ready' && chats && (
        <div data-whatsapp-picker className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[12.5px] font-semibold text-[var(--ink)]">{`Choose the chats ${BRAND.name} reads`}</h4>
            <span data-whatsapp-count className="text-[12px] text-[var(--ink-tertiary)]">
              {`${chosenCount} of ${chats.length} chosen`}
            </span>
          </div>
          {chats.length === 0 ? (
            <p className="text-[12.5px] text-[var(--ink-secondary)]">No chats found in WhatsApp yet.</p>
          ) : (
            <>
              <label className="flex cursor-pointer items-center gap-2.5 text-[12.5px] text-[var(--ink)]">
                <input
                  type="checkbox"
                  data-whatsapp-all
                  checked={draft.allChats}
                  onChange={(event) =>
                    setDraft(event.target.checked ? { allChats: true, chatIds: [] } : { allChats: false, chatIds: [] })
                  }
                />
                All chats, including new ones
              </label>
              {chats.length > 8 && (
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search chats"
                  aria-label="Search chats"
                  className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-2.5 text-[12.5px] text-[var(--ink)]"
                />
              )}
              <ul className="max-h-72 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-[var(--hairline)]">
                {visibleChats.map((chat) => {
                  const when = lastActive(chat);
                  return (
                    <li key={chat.id}>
                      <label
                        data-whatsapp-chat={chat.id}
                        className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-[12.5px]"
                      >
                        <input
                          type="checkbox"
                          checked={draft.allChats || chosen.has(chat.id)}
                          onChange={() => toggle(chat.id)}
                        />
                        <span className="min-w-0 flex-1 truncate text-[var(--ink)]">{chat.name}</span>
                        {chat.kind === 'group' && <span className="text-[11px] text-[var(--ink-tertiary)]">Group</span>}
                        {chat.archived && <span className="text-[11px] text-[var(--ink-tertiary)]">Archived</span>}
                        {when && <span className="text-[11px] tabular-nums text-[var(--ink-tertiary)]">{when}</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="compact"
              variant="primary"
              data-whatsapp-save
              loading={busy === 'save'}
              disabled={busy !== null || !changed}
              onClick={() => void save()}
            >
              Save choice
            </Button>
            {disconnectButton}
          </div>
        </div>
      )}
    </section>
  );
}
