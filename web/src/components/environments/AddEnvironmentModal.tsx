import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, Laptop, ScanSearch, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsItem, TabsPanel } from '@/components/ui/tabs';
import {
  environmentsApi as api, routeLabels, type ConnectedMachine, type Discovered, type Discovery, type Machine,
  type PairRequest, type RouteKind, type SignIn, type Suggestion,
} from '@/lib/environments-api';

/**
 * What the dialog opens with. `discovered` is a machine a paired machine links to in T3: the dialog
 * opens on direct pairing with its name, the address that machine reported and its ID filled in, so
 * the pairing is refused if the code belongs to another machine.
 */
export type PairOptions = {
  machine?: Machine; suggestion?: Suggestion; several?: boolean; initialTab?: number; discovered?: Discovered;
};
type Props = PairOptions & { connectAvailable: boolean; onClose(): void; onLinked(): void };
const tabs = ['This device', 'T3 Connect', 'Direct pair'];

/**
 * The machine a pairing on a tab must reach, when the dialog was opened for one. "This device" never
 * takes the ID of a machine linked in T3: that machine is another one.
 */
export function expectedMachine(tab: number, machine?: Machine, discovered?: Discovered): string | undefined {
  return tab === 0 ? machine?.id : machine?.id ?? discovered?.link.environmentId;
}
const errorText = (err: unknown) => err instanceof Error ? err.message : 'Check the connection and try again.';

export function AddEnvironmentModal({
  machine, suggestion, several, initialTab, discovered, connectAvailable, onLinked, onClose,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const hint = suggestion ?? discovered?.link.routeHints[0];
  // Without a T3 Connect client ID the sign-in tab is left out, not shown as switched off: the
  // operator's own T3 may well have T3 Connect on. Tabs keep their meaning, 0 to 2, either way.
  const shown = connectAvailable ? [0, 1, 2] : [0, 2];
  const at = (logical: number) => shown.indexOf(logical);
  const [chosen, setTab] = useState(initialTab ?? (hint || machine || several || discovered ? 2 : 0));
  // Whether sign-in is set up may only be known after the dialog opens, so the tab is kept within
  // the ones shown on every render.
  const tab = shown.includes(chosen) ? chosen : 2;
  const [local, setLocal] = useState<Discovery>();
  const [flow, setFlow] = useState<SignIn>();
  const [choices, setChoices] = useState<ConnectedMachine[]>();
  const [code, setCode] = useState(Boolean(hint));
  // A reported address comes with the route it was reported on. A pairing link carries its own
  // address, so its route starts on Automatic, which reads the route from that address.
  const [route, setRoute] = useState<RouteKind | ''>(hint?.kind ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    if (!flow || tab !== 1 || choices) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api.poll(flow!.flowId);
        if (!active) return;
        const wanted = expectedMachine(1, machine, discovered);
        if (result.machines) setChoices(result.machines.filter((m) => !wanted || m.environmentId === wanted));
        else timer = setTimeout(poll, result.retryMs ?? flow!.retryMs);
      } catch (err) {
        if (active) { setError(errorText(err)); setFlow(undefined); }
      }
    }
    timer = setTimeout(poll, flow.retryMs);
    return () => { active = false; clearTimeout(timer); };
  }, [flow, tab, choices, machine, discovered]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? '').trim();
    const name = value('name') || undefined;
    const environmentId = expectedMachine(tab, machine, discovered);
    const kind = value('kind') as Machine['kind'] || undefined;
    await act(async () => {
      if (several) {
        const lines = value('links').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (!lines.length || lines.length > 12) throw new Error('Paste one to twelve pairing links.');
        const failed = [];
        for (const link of lines) {
          try { await api.pair({ mode: 'direct', link }); }
          catch { failed.push(link); }
        }
        if (failed.length !== lines.length) onLinked();
        if (failed.length) {
          (form.elements.namedItem('links') as HTMLTextAreaElement).value = failed.join('\n');
          throw new Error('Paired ' + (lines.length - failed.length) + ' of ' + lines.length + '. Check the remaining links.');
        }
      } else {
        const request: PairRequest = tab === 0
          ? { mode: 'local', environmentId: environmentId ?? local?.environmentId, compatibility: local?.mode === 'compatibility', name }
          : tab === 1
            ? { mode: 'connect', flowId: flow!.flowId, environmentId: value('machine'), name }
            : { mode: 'direct', name, environmentId, kind, route: value('route') as RouteKind || undefined,
                ...(code ? { code: value('code'), url: value('url') } : { link: value('link') }) };
        await api.pair(request);
        onLinked();
      }
      onClose();
    });
  }

  const ready = tab === 2 || (tab === 0 ? Boolean(local) : Boolean(choices?.length));
  return (
    <dialog ref={ref} className="env-dialog" aria-labelledby="env-dialog-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <header className="mb-5 flex items-center justify-between gap-4">
        <h2 id="env-dialog-title" className="break-words text-lg font-semibold">
          {several ? 'Link several machines' : machine ? 'Add a link to ' + machine.name
            : discovered ? 'Pair ' + discovered.link.label : 'Add environment'}
        </h2>
        <button className="env-icon" type="button" aria-label="Close" disabled={busy} onClick={onClose}><X /></button>
      </header>
      {!several && <Tabs idPrefix="pair" className="env-tabs" size="compact" selectedIndex={at(tab)}
        onSelect={(i) => { if (!busy) { setTab(shown[i] ?? 0); setError(''); } }}>
        {shown.map((logical, index) => <TabsItem key={tabs[logical]} index={index} label={tabs[logical]} />)}
      </Tabs>}
      <form onSubmit={submit} autoComplete="off">
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <TabsPanel index={at(0)} selectedIndex={at(tab)} idPrefix="pair">
            <p>Auto-detect the T3 server running beside this app. This checks only the configured T3 folder.</p>
            {local && <div className="env-detected"><Laptop size={19} /><strong>{local.name}</strong>
              <span>{local.mode === 'rpc' ? 'T3 server' : 'Local history and CLI'}</span></div>}
            <Button type="button" variant="secondary" leadingIcon={ScanSearch} size="compact"
              onClick={() => void act(async () => { setLocal(undefined); setLocal(await api.discover()); })}>
              {local ? 'Check again' : 'Auto-detect'}
            </Button>
          </TabsPanel>
          {connectAvailable && <TabsPanel index={at(1)} selectedIndex={at(tab)} idPrefix="pair">
            {!flow ? <>
              <p>Sign in to choose a machine from your T3 account.</p>
              <Button type="button" variant="secondary" onClick={() => void act(async () => setFlow(await api.start()))}>
                Sign in with T3 Connect
              </Button>
            </> : !choices ? <>
              <p>Enter this code in T3 and approve access. This window will update when you finish.</p>
              <strong className="block font-mono text-xl tracking-wider">{flow.userCode}</strong>
              <a href={flow.verificationUrl} target="_blank" rel="noreferrer" className="env-link">Sign in <ExternalLink size={14} /></a>
            </> : choices.length ? <label>Machine<select name="machine">{choices.map((m) =>
              <option key={m.environmentId} value={m.environmentId}>{m.label}</option>)}</select></label>
              : <p>No matching machines. Turn on T3 Connect on the host and try again.</p>}
          </TabsPanel>}
          <TabsPanel index={at(2)} selectedIndex={at(tab)} idPrefix="pair">
            {several ? <label>Paste one T3 pairing link per line<textarea name="links" rows={5} spellCheck={false} required /></label>
              : <>
                <p>{discovered
                  ? discovered.via.name + ' links to ' + discovered.link.label + ' in T3. In T3 on ' + discovered.link.label
                    + ', open Settings, Sharing & access, and create a pairing code or link.'
                  : 'In T3, create a pairing link or code on the machine you want to add.'}</p>
                {code ? <>
                  <label>Server address<input name="url" type="url" required placeholder="https://workstation.example.ts.net"
                    defaultValue={hint?.origin} autoCapitalize="none" /></label>
                  <label>Pairing code<input name="code" type="password" required autoComplete="off" /></label>
                </> : <label>Pairing link<input name="link" type="password" required autoComplete="off" /></label>}
                <button type="button" className="env-link" data-env-pair-form onClick={() => {
                  setCode(!code);
                  setRoute(code ? '' : hint?.kind ?? '');
                }}>{code ? 'Use a pairing link' : 'Use a code instead'}</button>
                <div className="flex gap-3">
                  <label className="flex-1">Route<select name="route" value={route}
                    onChange={(e) => setRoute(e.target.value as RouteKind | '')}>
                    <option value="">Automatic</option>
                    {Object.entries(routeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select></label>
                  {!machine && <label className="flex-1">Machine type<select name="kind" defaultValue="">
                    <option value="">Automatic</option><option value="desktop">Desktop</option>
                    <option value="server">Server</option><option value="cloud">Cloud</option>
                  </select></label>}
                </div>
              </>}
          </TabsPanel>
          {ready && !several && !machine && <label>Display name <span className="font-normal">· optional</span>
            <input key={tab} name="name" maxLength={80} defaultValue={tab === 2 ? discovered?.link.label : undefined}
              placeholder={local && tab === 0 ? local.name : 'Use the machine name'} /></label>}
        </fieldset>
        {error && <p role="alert" className="mt-4 text-[var(--u-urgent-ink)]">{error}</p>}
        <footer className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="tertiary" disabled={busy} onClick={onClose}>Cancel</Button>
          {ready && <Button type="submit" variant="primary" loading={busy}>{several ? 'Link machines' : 'Connect'}</Button>}
        </footer>
      </form>
    </dialog>
  );
}
