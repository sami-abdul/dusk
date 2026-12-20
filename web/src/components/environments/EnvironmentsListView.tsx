import { useState } from 'react';
import { Cloud, Laptop, Plus, Server } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  environmentsApi as api, routeLabels, statusLabel, type Machine, type Patch, type RouteKind,
} from '@/lib/environments-api';
import type { PairOptions } from './AddEnvironmentModal';

export type Controls = {
  busy: boolean;
  add(options: PairOptions): void;
  run(action: () => Promise<unknown>): void;
};
export function MachineName({ machine }: { machine: Machine }) {
  const Icon = { desktop: Laptop, server: Server, cloud: Cloud }[machine.kind];
  const { routes, activeRoute, status } = machine;
  const count = routes.length;
  return <>
    <span className="env-machine-icon"><Icon size={19} /><i data-status={status} /></span>
    <span className="min-w-0 text-left">
      <strong className="block truncate text-sm font-semibold" title={machine.name}>{machine.name}</strong>
      <span className="block truncate text-xs text-ink-secondary">
        {status === 'online' && activeRoute ? routeLabels[activeRoute] : statusLabel[status]}
        {' · '}{count} {count === 1 ? 'link' : 'links'}
      </span>
    </span>
  </>;
}

export function MachineActions({ machine, controls }: { machine: Machine; controls: Controls }) {
  return <div className="ml-auto flex shrink-0 items-center gap-1">
    <button type="button" className="env-icon" title="Add a route" aria-label={'Add a route to ' + machine.name}
      disabled={controls.busy} onClick={() => controls.add({ machine })}><Plus /></button>
    <button type="button" className="env-switch" role="switch" aria-checked={machine.enabled}
      disabled={controls.busy} aria-label={'Enable ' + machine.name}
      onClick={() => controls.run(() => api.patch(machine.id, { enabled: !machine.enabled }))}><span /></button>
  </div>;
}

function MachineRow({ machine, controls }: { machine: Machine; controls: Controls }) {
  const [confirm, setConfirm] = useState(false);
  const [test, setTest] = useState('');
  const { id, activeRoute, routes, preferredRoute, enabled, status } = machine;
  const preferred = preferredRoute ?? routes[0]?.kind;
  const patch = (values: Patch) => controls.run(() => api.patch(id, values));
  return <li className="space-y-4 border-b border-hairline py-5 first:pt-0">
    <header className="flex items-center gap-3">
      <MachineName machine={machine} />
      <MachineActions machine={machine} controls={controls} />
    </header>
    <div className="flex flex-wrap items-center gap-2">
      {routes.map((r) => <span key={r.kind} data-active={r.kind === activeRoute} className="env-route-badge"
        title={r.origin ?? 'Uses local T3 history'}>
        {routeLabels[r.kind]} · {r.kind === activeRoute && 'Active · '}
        {r.health === 'healthy' && r.latencyMs !== null ? r.latencyMs + ' ms' :
          r.health === 'unauthorized' ? 'Pair again' : r.health}
      </span>)}
      {machine.suggestedRoutes.map((route) => <button className="env-link" key={route.origin} type="button"
        onClick={() => controls.add({ machine, suggestion: route })}>
        <Plus size={14} />{routeLabels[route.kind]}</button>)}
    </div>
    {activeRoute && preferred && activeRoute !== preferred &&
      <p>Using {routeLabels[activeRoute]} until {routeLabels[preferred]} is stable.</p>}
    {status === 'degraded' && <p>Offline. Open requests stay in the inbox until the machine reconnects.</p>}
    {status === 'sign_in' && <p>Session expired. <button className="env-link" type="button"
      onClick={() => controls.add({ machine })}>Pair again</button></p>}
    <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-3" disabled={controls.busy}>
      <label>Display name
        <input key={machine.name} maxLength={80} defaultValue={machine.name}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={(e) => {
            const value = e.target.value.trim();
            e.target.value = machine.name;
            if (value && value !== machine.name) patch({ name: value });
          }} />
      </label>
      <label>Preferred route
        <select value={preferredRoute ?? ''} onChange={(e) => patch({ preferredRoute: e.target.value as RouteKind || null })}>
          <option value="">Automatic</option>
          {routes.map((r) => <option key={r.kind} value={r.kind}>{routeLabels[r.kind]}</option>)}
        </select>
      </label>
      <label>Open threads in
        <select value={machine.linkOut} onChange={(e) => patch({ linkOut: e.target.value as Machine['linkOut'] })}>
          <option value="app">T3 desktop</option><option value="web">T3 web</option>
        </select>
      </label>
    </fieldset>
    {routes.some((r) => r.kind === 'local' && r.mode === 'rpc') &&
      <label className="flex items-center gap-2"><input type="checkbox" disabled={controls.busy} checked={machine.localFallback}
        onChange={(e) => patch({ localFallback: e.target.checked })} />Use local history and CLI if offline</label>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="compact" variant="secondary" disabled={!enabled || controls.busy}
        onClick={() => controls.run(() => api.probe(id))}>Check routes</Button>
      <Button type="button" size="compact" variant="tertiary" disabled={!enabled || controls.busy}
        onClick={() => controls.run(async () => {
          setTest('');
          setTest((await api.test(id)).canDispatch ? 'Reply access verified. No message sent.' : 'Read access only. No message sent.');
        })}>Test reply access</Button>
      {!confirm && <button type="button" className="ml-auto text-[var(--u-urgent-ink)]" disabled={controls.busy}
        onClick={() => setConfirm(true)}>Disconnect</button>}
    </div>
    {test && <p role="status">{test}</p>}
    {confirm && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm disconnect">
      <span className="mr-auto">Remove all links and saved credentials for {machine.name}?</span>
      <Button type="button" size="compact" variant="tertiary" onClick={() => setConfirm(false)}>Cancel</Button>
      <Button type="button" size="compact" variant="secondary" disabled={controls.busy}
        onClick={() => controls.run(() => api.disconnect(id))}>Disconnect machine</Button>
    </div>}
  </li>;
}

export function EnvironmentsListView({ machines, controls }: { machines: Machine[]; controls: Controls }) {
  return <ul aria-label="Machines">{machines.map((machine) =>
    <MachineRow key={machine.id} machine={machine} controls={controls} />)}</ul>;
}
