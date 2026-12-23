import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { BRAND } from '@dusk/shared/brand';
import type { WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { toast } from '@/components/liquid-glass/glass-toast';
import { CommandToRun } from '@/components/restart/StartByHand';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { WhatsAppApi } from '@/lib/whatsapp-api';
import { ChatPicker } from './ChatPicker';
import { QuestionDrawing } from './mac-drawings';
import { LOOKING_MS, PermissionSteps } from './PermissionSteps';
import { useMoment } from './useMoment';
import { useWhatsApp, type WhatsAppControl, type WhatsAppView } from './useWhatsApp';
import { DISCONNECT_WORDS, hasPicks, onDuskMac, stateWords } from './whatsapp-words';
import { Words } from './Words';
import './whatsapp.css';

/** WhatsApp on the Mac, as Settings shows it: a card of its own that follows WhatsApp while it is on the page. */
export function WhatsAppConnectPanel({
  api, here, initial = null, className,
}: {
  /** Replaced in tests. */
  api?: WhatsAppApi;
  /** Whether this page is open on the Mac Dusk runs on. Replaced in tests. */
  here?: boolean;
  /** A state already known, such as in a render test. The panel then does not ask the server first. */
  initial?: WhatsAppView | null;
  className?: string;
}) {
  const wa = useWhatsApp({ api, initial });
  return (
    <section className={cn('rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-4', className)}>
      <WhatsAppPanel wa={wa} here={here} />
    </section>
  );
}

/** Saves the picked chats and says what Dusk reads now. Null when they were not saved: the panel says why. */
export async function savePicks(wa: WhatsAppControl): Promise<WhatsAppStatusResponse | null> {
  const { picks } = wa;
  const after = await wa.save();
  // Disconnected meanwhile, such as from another page: nothing was saved, and the panel offers Connect.
  if (after && !after.connected) return null;
  if (after) {
    toast.success(
      picks.allChats ? `${BRAND.name} reads all your WhatsApp chats` : hasPicks(picks) ? `${BRAND.name} reads the WhatsApp chats you chose` : `${BRAND.name} reads no WhatsApp chats now`,
      hasPicks(picks) ? { description: 'They show in Comms in a moment.' } : undefined
    );
  }
  return after;
}

/**
 * From Connect to the chosen chats. Every state says what is so and has one next step, and the panel
 * moves on by itself when that step is done. Nothing here sends a message.
 */
export function WhatsAppPanel({
  wa, here = onDuskMac(), onSaved,
}: {
  wa: WhatsAppControl;
  here?: boolean;
  /** Runs after a choice of chats was saved, for a setup screen that moves on. */
  onSaved?: (status: WhatsAppStatusResponse) => void;
}) {
  const { status, chats, busy } = wa;
  // Dusk can read, and the list is on its way.
  const listComes = status?.state === 'ready' && chats === null;
  const words = status && !listComes ? stateWords(status, here, chats?.length === 0) : null;
  const title = words?.title ?? 'Looking at WhatsApp';
  const { root, head, said } = useKeepsPlace(title, words !== null);

  const save = async () => {
    const after = await savePicks(wa);
    if (after) onSaved?.(after);
  };

  const [pressed, sayPressed] = useMoment(LOOKING_MS);
  const check = () => {
    sayPressed();
    void wa.check();
  };

  const looking = pressed || busy === 'check';
  const next = words?.next;
  return (
    <div ref={root} data-whatsapp-panel data-state={status?.state ?? 'loading'} className="wa" onKeyDown={keepEnter}>
      <p className="sr-only" role="status">{said}</p>
      <div className="wa-head">
        <h3 ref={head} tabIndex={-1}>{title}</h3>
        {words?.lines.map((line) => <p key={line}><Words>{line}</Words></p>)}
      </div>
      {words?.command && <div className="wa-act"><CommandToRun command={words.command} /></div>}

      {wa.problem && <p role="alert" className="wa-problem" data-whatsapp-problem>{wa.problem}</p>}

      {status?.state === 'asking' && status.fullDiskAccess && <QuestionDrawing program={status.fullDiskAccess} />}
      {status?.state === 'needs_full_disk_access' && status.fullDiskAccess && (
        <PermissionSteps wa={wa} help={status.fullDiskAccess} here={here} />
      )}
      {status?.state === 'ready' && chats !== null && chats.length > 0 && (
        <ChatPicker
          chats={chats}
          picks={wa.picks}
          saved={status.selection}
          unsaved={wa.unsaved}
          saving={busy === 'save'}
          onPick={wa.pick}
          onSave={() => void save()}
        />
      )}

      {next && (
        <div className="wa-buttons">
          {'href' in next ? (
            <Button asChild size="compact" variant="primary" trailingIcon={next.href.startsWith('https:') ? ExternalLink : undefined} data-whatsapp-next>
              <a href={next.href} {...(next.href.startsWith('https:') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{next.text}</a>
            </Button>
          ) : (
            <Button
              type="button"
              size="compact"
              variant={next.press === 'connect' ? 'primary' : 'secondary'}
              data-whatsapp-next
              data-whatsapp-connect={next.press === 'connect' || undefined}
              // A look says so in words: a loading button is off, and loses the keyboard while it is.
              loading={next.press === 'connect' && busy === 'connect'}
              onClick={() => (next.press === 'connect' ? void wa.connect() : check())}
            >
              {next.press === 'check' && looking ? 'Looking now' : next.text}
            </Button>
          )}
        </div>
      )}

      {status?.connected && <Disconnect wa={wa} />}
    </div>
  );
}

/** Asks once when chats were chosen, because the choice goes too. */
function Disconnect({ wa }: { wa: WhatsAppControl }) {
  const [asking, setAsking] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (asked.current) opener.current?.focus();
    asked.current = asking;
  }, [asking]);
  const busy = wa.busy === 'disconnect';
  const disconnect = async () => {
    if (await wa.disconnect()) toast.success('WhatsApp disconnected', { description: `${BRAND.name} no longer reads it.` });
  };
  if (!asking) {
    return (
      <div className="wa-leave">
        <Button
          ref={opener}
          type="button"
          size="compact"
          variant="ghost"
          loading={busy}
          data-whatsapp-disconnect
          onClick={() => (wa.status && hasPicks(wa.status.selection) ? setAsking(true) : void disconnect())}
        >
          Disconnect WhatsApp
        </Button>
      </div>
    );
  }
  return (
    <div
      className="wa-leave"
      role="group"
      aria-label="Disconnect WhatsApp"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setAsking(false);
      }}
    >
      <p>{DISCONNECT_WORDS}</p>
      <span className="wa-buttons">
        <Button ref={keep} type="button" size="compact" variant="secondary" onClick={() => setAsking(false)}>Keep it</Button>
        <Button type="button" size="compact" variant="destructive" data-whatsapp-disconnect-now loading={busy} onClick={() => void disconnect()}>Disconnect</Button>
      </span>
    </div>
  );
}

/** Setup goes on with Enter wherever no control has the keyboard. Inside this panel that would leave it half done. */
function keepEnter(event: KeyboardEvent<HTMLElement>): void {
  const control = (event.target as HTMLElement).closest?.('button, a[href]');
  if (event.key === 'Enter' && !control) event.stopPropagation();
}

/**
 * The panel changes by itself, and the control that had the keyboard can go with the old state. The
 * new heading takes the keyboard then. In any other case the change is only said to a screen reader.
 */
function useKeepsPlace(title: string, known: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState('');
  const inside = useRef(false);
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFocus = (event: FocusEvent) => {
      inside.current = root.current?.contains(event.target as Node) ?? false;
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);

  useEffect(() => {
    if (!known || last.current === title) return;
    const first = last.current === null;
    last.current = title;
    if (first) return;
    const active = globalThis.document?.activeElement;
    const lost = inside.current && (!active || active === document.body);
    if (lost) head.current?.focus({ preventScroll: true });
    else setSaid(title);
    // A person who is at it here reads on from the top. Nobody else's page moves.
    if (inside.current) head.current?.scrollIntoView({ block: 'nearest' });
  }, [known, title]);

  return { root, head, said };
}
