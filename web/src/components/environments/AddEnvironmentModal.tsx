import { useEffect, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { BRAND, type SetupMapMachine } from '@dusk/shared';
import { Button } from '@/components/ui/button';
import type { Machines } from '@/hooks/use-machines';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { pairingSteps } from '@/lib/machines';

export interface PairOptions {
  /** The machine the link must belong to. A link of another machine is refused. */
  machine?: Pick<SetupMapMachine, 'environmentId' | 'label' | 'paired' | 'connection'>;
  /** One link per line, for several machines. */
  several?: boolean;
}

/** Adds a machine with a pairing link from its own T3, or with its address and a code. */
export function AddEnvironmentModal({ machine, several, pair, onClose }: PairOptions & {
  pair: Machines['pair'];
  /** `added` once a machine was connected. */
  onClose(added?: boolean): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // A paired machine that needs a link has lost its access. Any other already has a route that works.
  const another = machine?.paired && machine.connection.fix !== 'link';
  const [kind, setKind] = useState<'link' | 'code'>('link');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useBackLayer(BACK.window, true, () => (busy ? false : onClose()));
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    // Opening a dialog gives its first button the keyboard's place. The person is here to paste.
    dialog.querySelector<HTMLElement>('input, textarea')?.focus();
    return () => dialog.close();
  }, []);

  /** Pairs each link and keeps those that did not work, with the first reason. */
  async function pairSeveral(field: HTMLTextAreaElement) {
    const links = field.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!links.length || links.length > 12) throw new Error('Paste one to twelve pairing links, one per line.');
    const left: string[] = [];
    let reason = '';
    for (const link of links) {
      try { await pair({ mode: 'direct', link }); }
      catch (err) { left.push(link); reason ||= (err as Error).message; }
    }
    if (!left.length) return;
    field.value = left.join('\n');
    throw new Error(`Connected ${links.length - left.length} of ${links.length}. ${reason}`);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = event.currentTarget.elements;
    const value = (name: string) => (fields.namedItem(name) as HTMLInputElement).value.trim();
    setBusy(true);
    setError('');
    try {
      if (several) await pairSeveral(fields.namedItem('links') as HTMLTextAreaElement);
      else {
        await pair({ mode: 'direct', environmentId: machine?.environmentId,
          ...(kind === 'link' ? { link: value('link') } : { code: value('code'), url: value('url') }) });
      }
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="env-dialog" aria-labelledby="env-dialog-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      // Chrome on Android closes a dialog by itself at the second back in a row, whatever `onCancel` says.
      onClose={() => {
        const dialog = ref.current;
        if (!dialog || dialog.open) return;
        if (busy) dialog.showModal();
        else onClose();
      }}>
      <header className="mb-4 flex items-center justify-between gap-4">
        <h2 id="env-dialog-title" className="break-words text-lg font-semibold">
          {several ? 'Add several machines' : !machine ? 'Add a machine'
            : another ? `Add another address for ${machine.label}` : `Pair ${machine.label}`}
        </h2>
        <button className="env-icon" type="button" aria-label="Close" disabled={busy} onClick={() => onClose()}><X /></button>
      </header>
      <form onSubmit={submit} autoComplete="off">
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <p>{pairingSteps(several ? 'link' : kind, machine?.label)}</p>
          {another && <p>{BRAND.name} finds most addresses by itself. Add one here only when it is missing.</p>}
          {several ? <label>Pairing links, one per line<textarea name="links" rows={5} spellCheck={false} required autoFocus /></label>
            : kind === 'link' ? <label key="link">Pairing link
              <input name="link" type="password" required maxLength={8192} autoComplete="off" autoFocus /></label>
              : <>
                <label key="url">Machine address<input name="url" type="url" required maxLength={2048} placeholder="https://studio.example.ts.net"
                  autoCapitalize="none" autoFocus /></label>
                <label key="code">Pairing code<input name="code" type="password" required autoComplete="off" /></label>
              </>}
          {!several && <button type="button" className="env-link" data-env-pair-form onClick={() => setKind(kind === 'link' ? 'code' : 'link')}>
            {kind === 'link' ? 'Use a code instead' : 'Use a pairing link'}</button>}
        </fieldset>
        {error && <p role="alert" className="mt-4 text-[var(--u-urgent-ink)]">{error}</p>}
        <footer className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="tertiary" disabled={busy} onClick={() => onClose()}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>{several ? 'Connect machines' : 'Connect'}</Button>
        </footer>
      </form>
    </dialog>
  );
}
