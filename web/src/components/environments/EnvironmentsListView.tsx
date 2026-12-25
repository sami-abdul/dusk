import { useState } from 'react';
import { Cloud, Laptop, LoaderCircle, Plus, Server } from 'lucide-react';
import type { EnvironmentRoute, SetupMapMachine } from '@dusk/shared';
import { Button } from '@/components/ui/button';
import { environmentsApi as api, routeLabel, type Machine, type Patch, type RouteKind } from '@/lib/environments-api';
import { isConnecting, machineButton, machineText, wayText } from '@/lib/machines';
import type { PairOptions } from './AddEnvironmentModal';

/** One machine and how it stands, with its routes and settings once it has been connected. */
export interface Row {
  machine: SetupMapMachine;
  view?: Machine;
}

export interface Controls {
  /** Something other than connecting a machine is under way. */
  busy: boolean;
  /** Opens the dialog for a pairing link. */
  add(options: PairOptions): void;
  connect(id: string): void;
  run(action: () => Promise<unknown>): void;
  /** Shows a line until the next press. */
  say(text: string | null): void;
}

const icons = { desktop: Laptop, server: Server, cloud: Cloud };

export function MachineName({ row: { machine, view } }: { row: Row }) {
  const Icon = icons[view?.kind ?? (machine.source === 'this_device' ? 'desktop' : 'server')];
  const text = machineText(machine);
  return <>
    <span className="env-machine-icon"><Icon size={19} /><i data-state={machine.connection.state} /></span>
    <span className="min-w-0 text-left">
      <span className="flex items-center gap-2">
        <strong className="truncate text-sm font-semibold" title={machine.label}>{machine.label}</strong>
        {machine.source === 'this_device' && <span className="env-tag">This device</span>}
      </span>
      <span className="env-state" title={text}>{text}</span>
    </span>
  </>;
}

/** The one button that puts a machine right, or nothing when none does. */
export function MachineButton({ machine, controls }: { machine: SetupMapMachine; controls: Controls }) {
  if (isConnecting(machine)) return <LoaderCircle size={16} className="ml-auto shrink-0 animate-spin" aria-hidden />;
  const label = machineButton(machine);
  return label && <Button type="button" size="compact" variant="secondary" className="ml-auto shrink-0"
    aria-label={`${label}, ${machine.label}`} data-env-connect={machine.environmentId}
    onClick={(event) => {
      if (machine.connection.fix === 'link') return controls.add({ machine });
      // The button goes away with the press, so its machine takes the focus and Tab goes on from there.
      event.currentTarget.closest<HTMLElement>('[tabindex]')?.focus();
      controls.connect(machine.environmentId);
    }}>{label}</Button>;
}

/** What the last check of a route found. */
function routeText({ health, latencyMs }: EnvironmentRoute): string {
  if (health === 'healthy') return latencyMs === null ? 'answers' : `${latencyMs} ms`;
  return health === 'offline' ? 'no answer' : health === 'unauthorized' ? 'refused' : 'not checked yet';
}

function MachineSettings({ machine, view, controls }: { machine: SetupMapMachine; view: Machine; controls: Controls }) {
  const [confirm, setConfirm] = useState(false);
  const [test, setTest] = useState('');
  const { id, name, routes, preferredRoute, enabled, thisDevice } = view;
  const label = (kind: RouteKind) => routeLabel(kind, thisDevice);
  const { state, route: inUse, reserve } = machine.connection;
  const patch = (values: Patch) => controls.run(() => api.patch(id, values));
  return <>
    <div className="flex flex-wrap items-center gap-2">
      {routes.map((route) => <span key={route.kind} data-active={route.kind === inUse} className="env-route-badge"
        title={route.origin ?? 'Reads the T3 history on this device'}>
        {label(route.kind)} · {route.kind === inUse ? 'in use · ' : reserve?.includes(route.kind) && 'in reserve · '}{route.unencrypted && 'not encrypted · '}{routeText(route)}
      </span>)}
      {!thisDevice && <button className="env-link" type="button" onClick={() => controls.add({ machine })}>
        <Plus size={14} />Add another address</button>}
    </div>
    {/* The line of a machine that can only be read says that, and not how it is reached. */}
    {state === 'read_only' && <p>{wayText(machine.connection)}</p>}
    <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-3" disabled={controls.busy}>
      <label>Name
        <input key={name} maxLength={80} defaultValue={name}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={(e) => {
            const value = e.target.value.trim();
            e.target.value = name;
            if (value && value !== name) patch({ name: value });
          }} />
      </label>
      <label>Route to use
        <select value={preferredRoute ?? ''} onChange={(e) => patch({ preferredRoute: e.target.value as RouteKind || null })}>
          <option value="">The best that answers</option>
          {routes.map((r) => <option key={r.kind} value={r.kind}>{label(r.kind)} first</option>)}
        </select>
      </label>
      <label>Open its threads in
        <select value={view.linkOut} onChange={(e) => patch({ linkOut: e.target.value as Machine['linkOut'] })}>
          <option value="app">T3's app or its own page</option><option value="web">T3 on the web (app.t3.codes)</option>
        </select>
      </label>
    </fieldset>
    {view.linkOut === 'web' && <p>app.t3.codes shows a thread only in a browser that is connected to this machine there. On a phone with T3's app, it opens that app.</p>}
    <label className="env-check"><input type="checkbox" disabled={controls.busy} checked={enabled} data-env-enabled={id}
      onChange={(e) => patch({ enabled: e.target.checked })} />
      <span>Use this machine. Turned off, its threads leave the inbox and nothing is sent to it.</span></label>
    {thisDevice && routes.some((r) => r.kind === 'local' && r.mode === 'rpc') &&
      <label className="env-check"><input type="checkbox" disabled={controls.busy} checked={view.localFallback}
        onChange={(e) => patch({ localFallback: e.target.checked })} />
        <span>Keep showing its threads while T3 is closed.</span></label>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="compact" variant="secondary" disabled={!enabled || controls.busy}
        onClick={() => controls.run(() => api.probe(id))}>Check now</Button>
      <Button type="button" size="compact" variant="tertiary" disabled={!enabled || controls.busy}
        onClick={() => controls.run(async () => {
          setTest('');
          setTest((await api.test(id)).canDispatch ? 'Replies work. Nothing was sent.' : 'It can be read, but not answered. Nothing was sent.');
        })}>Test replies</Button>
      {!confirm && <button type="button" className="ml-auto text-[var(--u-urgent-ink)]" disabled={controls.busy}
        aria-label={`Disconnect ${name}`} onClick={() => setConfirm(true)}>Disconnect</button>}
    </div>
    {test && <p role="status">{test}</p>}
    {confirm && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm disconnect">
      <span className="mr-auto">Disconnect {name}? Its threads leave the inbox, and its saved access is deleted.</span>
      <Button type="button" size="compact" variant="tertiary" onClick={() => setConfirm(false)}>Cancel</Button>
      <Button type="button" size="compact" variant="secondary" loading={controls.busy}
        onClick={() => controls.run(async () => controls.say((await api.disconnect(id)).note))}>Disconnect machine</Button>
    </div>}
  </>;
}

export function EnvironmentsListView({ rows, controls }: { rows: Row[]; controls: Controls }) {
  return <ul aria-label="Machines">{rows.map((row) =>
    <li key={row.machine.environmentId} className="space-y-4 border-b border-hairline py-5 first:pt-0">
      <header className="flex items-center gap-3" tabIndex={-1}>
        <MachineName row={row} />
        <MachineButton machine={row.machine} controls={controls} />
      </header>
      {row.view && <MachineSettings machine={row.machine} view={row.view} controls={controls} />}
    </li>)}</ul>;
}
