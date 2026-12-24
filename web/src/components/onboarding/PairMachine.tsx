import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, CircleAlert, Link2, LoaderCircle } from 'lucide-react';
import type { PairRequest, SetupMapMachine } from '@dusk/shared';
import { pairingSteps } from '@/lib/machines';

type Status = { tone: 'ok' | 'warn'; text: string } | null;

/**
 * Pairs a machine with a link from its own T3, or with its address and a code. Opened for one machine
 * of the list it takes a link alone, and a link of another machine is refused.
 */
export function PairMachine({ machine, elsewhere, onPair, onClose }: {
  machine?: Pick<SetupMapMachine, 'environmentId' | 'label'>;
  /** The person's T3 is on another computer than this one, which may have no screen. */
  elsewhere?: boolean;
  /** Resolves with what happened, and fails with the reason. */
  onPair: (request: PairRequest) => Promise<string>;
  /** Closes the form. Its field, which goes away with it, had the keyboard's place. */
  onClose: (field: HTMLElement) => void;
}) {
  const [kind, setKind] = useState<'link' | 'code'>('link');
  const [value, setValue] = useState('');
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const pair = async () => {
    if (busy) return;
    const given = value.trim();
    const address = url.trim();
    if (!given || (kind === 'code' && !address)) {
      setStatus({ tone: 'warn', text: !given ? (kind === 'link' ? 'Paste a pairing link first.' : 'Enter a pairing code first.') : "Enter the machine's address first." });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const done = await onPair({
        mode: 'direct', ...(kind === 'link' ? { link: given } : { code: given, url: address }), ...(machine ? { environmentId: machine.environmentId } : {}),
      });
      if (!alive.current) return;
      setValue('');
      setStatus({ tone: 'ok', text: done });
    } catch (err) {
      if (alive.current) setStatus({ tone: 'warn', text: (err as Error).message });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void pair();
    } else if (event.key === 'Escape') {
      // Closes the panel, not the whole setup.
      event.preventDefault();
      event.stopPropagation();
      onClose(event.currentTarget);
    }
  };

  const named = machine ? ` for ${machine.label}` : '';
  return (
    <div className="onb-pair-panel" data-onb-pair-panel={machine?.environmentId ?? ''}>
      {!machine && (
        <div className="onb-segment" role="radiogroup" aria-label="Pair with">
          {(['link', 'code'] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} data-onb-pair-kind={k} onClick={() => setKind(k)}>
              {k === 'link' ? 'Link' : 'Code'}
            </button>
          ))}
        </div>
      )}
      <span className="onb-note">
        {elsewhere && kind === 'link' ? (
          <>
            In T3 on that computer, open Settings, Sharing & access, and create a pairing link with Standard permissions.
            Or run <code>t3 pair</code> in its terminal. Paste the link here.
          </>
        ) : pairingSteps(kind, machine?.label)}
      </span>
      {kind === 'code' && (
        <input
          className="onb-input"
          data-onb-pair-url
          aria-label="Machine address"
          placeholder="Machine address, such as https://192.168.1.20:3773"
          value={url}
          maxLength={2048}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={onKey}
        />
      )}
      <div className="onb-pair-row">
        <input
          className="onb-input"
          data-onb-pair-input
          aria-label={(kind === 'link' ? 'Pairing link' : 'Pairing code') + named}
          placeholder={kind === 'link' ? 'Paste a pairing link' : 'Pairing code'}
          autoFocus
          value={value}
          maxLength={8192}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKey}
        />
        <button type="button" className="onb-btn" data-size="xs" data-onb-pair-submit disabled={busy} aria-busy={busy || undefined} onClick={() => void pair()}>
          {busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Link2 aria-hidden="true" />} Pair
        </button>
      </div>
      {status && (
        <p className="onb-status" data-tone={status.tone} role={status.tone === 'ok' ? 'status' : 'alert'} data-onb-pair-status>
          {status.tone === 'ok' ? <Check aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
          <span>{status.text}</span>
        </p>
      )}
    </div>
  );
}
