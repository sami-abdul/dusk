import { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, Laptop, Link2, List, Map as MapIcon, Network, Plus, RefreshCw, Search, Waypoints } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsItem, TabsPanel } from '@/components/ui/tabs';
import {
  discoveredMatches, environmentsApi as api, linkStatusLabel, listMatches, routeLabels, type Discovered, type Machine, type MachineList,
  type RouteKind,
} from '@/lib/environments-api';
import { EnvironmentsListView, MachineActions, MachineName, type Controls } from './EnvironmentsListView';
import { AddEnvironmentModal, type PairOptions } from './AddEnvironmentModal';
import './environments.css';

const routes = Object.keys(routeLabels) as RouteKind[];
const icons = { local: Laptop, lan: Network, tailscale: Waypoints, t3_connect: Cloud };
const live = (m: Machine) => m.status === 'online' || m.status === 'compatibility';
const curve = (x1: number, y1: number, x2: number, y2: number) =>
  'M' + x1 + ' ' + y1 + ' C' + (x1 + x2) / 2 + ' ' + y1 + ' ' + (x1 + x2) / 2 + ' ' + y2 + ' ' + x2 + ' ' + y2;

/** A machine a paired machine links to in T3. It has no route from here yet, so no line reaches it. */
function DiscoveredNode({ item, top, controls }: { item: Discovered; top: number; controls: Controls }) {
  const { link, via } = item;
  return <div className="env-machine" data-linked style={{ top }}>
    <span className="env-detail">
      <span className="env-machine-icon"><Link2 size={17} /></span>
      <span className="min-w-0 text-left">
        <strong className="block truncate text-sm font-semibold" title={link.label}>{link.label}</strong>
        <span className="block truncate text-xs text-ink-secondary">{linkStatusLabel[link.status]} · via {via.name}</span>
      </span>
    </span>
    <Button type="button" size="compact" variant="secondary" disabled={controls.busy} aria-label={'Pair ' + link.label}
      onClick={() => controls.add({ discovered: item })}>Pair</Button>
  </div>;
}

function Topology({ machines, discovered, controls, details }: {
  machines: Machine[]; discovered: Discovered[]; controls: Controls; details(m: Machine): void;
}) {
  const rows = machines.length + discovered.length;
  const height = Math.max(350, rows * 94 + 32);
  const mid = height / 2;
  const routeY = (kind: RouteKind) => mid + (routes.indexOf(kind) - 1.5) * 76;
  const machineY = (index: number) => mid + (index - (rows - 1) / 2) * 94;
  const active = new Set(machines.filter(live).map((m) => m.activeRoute));
  const layout = (compact: boolean) => {
    const from = compact ? 180 : 415;
    const to = compact ? 555 : 715;
    const lines: { key: string; active: boolean; d: string }[] = routes.map((kind) => ({
      key: kind, active: active.has(kind), d: compact
        ? 'M180 0 V' + routeY(kind) : curve(105, mid, from, routeY(kind)),
    }));
    machines.forEach((m, index) => m.routes.forEach((r) => lines.push({
      key: m.id + ':' + r.kind, active: live(m) && m.activeRoute === r.kind,
      d: curve(from, routeY(r.kind), to, machineY(index)),
    })));
    return <svg className={compact ? 'env-narrow' : 'env-wide'} aria-hidden viewBox={'0 0 1000 ' + height}
      preserveAspectRatio="none">
      {lines.sort((a, b) => Number(a.active) - Number(b.active)).map((line) =>
        <path key={line.key} d={line.d} data-active={line.active} vectorEffect="non-scaling-stroke" />)}
    </svg>;
  };
  return <div className="env-plot" data-environments-map>
    <div className="env-source"><span>This app</span><strong><Laptop size={17} />This device</strong></div>
    <div className="env-graph" style={{ height }}>
      {layout(false)}{layout(true)}
      {routes.map((kind) => {
        const Icon = icons[kind];
        return <div className="env-route" data-active={active.has(kind)} key={kind} style={{ top: routeY(kind) }}>
          <Icon size={16} />{routeLabels[kind]}
        </div>;
      })}
      {!rows && <div className="env-machine env-empty">
        <strong>No machines linked</strong><span>Connect this device or pair a remote T3 server.</span>
        <button type="button" className="env-link" onClick={() => controls.add({})}><Plus size={15} />Add environment</button>
      </div>}
      {machines.map((machine, index) => <div key={machine.id} className="env-machine" style={{ top: machineY(index) }}>
        <button type="button" className="env-detail" aria-label={'Manage ' + machine.name} onClick={() => details(machine)}>
          <MachineName machine={machine} />
        </button>
        <MachineActions machine={machine} controls={controls} />
      </div>)}
      {discovered.map((item, index) => <DiscoveredNode key={'linked:' + item.link.environmentId} item={item}
        top={machineY(machines.length + index)} controls={controls} />)}
    </div>
  </div>;
}

export function EnvironmentsMapView({ initialData, initialMode = 'map' }: {
  initialData?: MachineList; initialMode?: 'map' | 'list';
} = {}) {
  const [mode, setMode] = useState(initialMode === 'map' ? 0 : 1);
  const [data, setData] = useState(initialData);
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<PairOptions>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const next = await api.list();
      if (current === sequence.current) { setData(next); setLoadError(''); }
    } catch (e) { if (current === sequence.current) setLoadError((e as Error).message); }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    return () => { clearInterval(timer); sequence.current++; };
  }, [refresh]);
  const controls: Controls = {
    busy, add: setModal,
    async run(action) {
      if (busy) return;
      setBusy(true);
      setError('');
      try { await action(); await refresh(); }
      catch (e) { setError((e as Error).message); }
      finally { setBusy(false); }
    },
  };
  const search = query.toLowerCase().trim();
  const machines = (data?.environments ?? []).filter((m) => m.name.toLowerCase().includes(search));
  const discovered = discoveredMatches(data?.environments ?? [], search);
  const listed = listMatches(data?.environments ?? [], search);
  const summary = data?.summary;
  const empty = <p className="py-10 text-center">{query ? 'No matching machines.' : 'No machines linked yet.'}</p>;
  return <section className="env-view" aria-labelledby="env-heading">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="env-heading" className="text-lg font-semibold text-ink">Environments</h2>
        {summary && <p className="mt-0.5 tabular-nums" role="status">
          {summary.online} of {summary.total} online · {summary.links} {summary.links === 1 ? 'link' : 'links'}
          {summary.degraded > 0 && <span className="text-[var(--u-high-ink)]"> · {summary.degraded} need attention</span>}
          {summary.discovered > 0 && <> · {summary.discovered} more linked in T3</>}
        </p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="compact" leadingIcon={RefreshCw} disabled={busy}
          onClick={() => controls.run(api.probeAll)}>{busy ? 'Updating…' : 'Update all'}</Button>
        <Button type="button" variant="primary" size="compact" leadingIcon={Plus} data-add-environment
          onClick={() => setModal({})}>Add environment</Button>
      </div>
    </header>
    <div className="my-5 flex flex-wrap items-center justify-between gap-3">
      <Tabs selectedIndex={mode} onSelect={setMode} idPrefix="env-mode" aria-label="Environment view" size="compact">
        <TabsItem index={0} label="Map" icon={MapIcon} /><TabsItem index={1} label="List" icon={List} />
      </Tabs>
      <label className="env-search"><Search size={15} />
        <input type="search" value={query} aria-label="Find a machine" placeholder="Find a machine" onChange={(e) => setQuery(e.target.value)} />
      </label>
    </div>
    {(error || loadError) && <p role="alert" className="mb-4 text-[var(--u-urgent-ink)]">{error || loadError}</p>}
    {/* The server says when the T3 on this computer is another profile than this inbox's. */}
    {data?.profile?.message && <p role="alert" className="mb-4 text-[var(--u-urgent-ink)]" data-profile-mismatch>
      {data.profile.message}</p>}
    {!data && !loadError && <p role="status">Loading machines…</p>}
    {data && <>
      <TabsPanel index={0} selectedIndex={mode} idPrefix="env-mode">
        {machines.length || discovered.length || !query ? <Topology machines={machines} discovered={discovered}
          controls={controls} details={(m) => { setQuery(m.name); setMode(1); }} /> : empty}
      </TabsPanel>
      <TabsPanel index={1} selectedIndex={mode} idPrefix="env-mode">
        {listed.length ? <EnvironmentsListView machines={listed} controls={controls} /> : empty}
      </TabsPanel>
    </>}
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p>{mode === 0 ? 'Green lines show active routes.' : 'Automatic checks routes in order, starting with this device.'}</p>
      <button type="button" className="env-link" onClick={() => setModal({ several: true })}>Link several…</button>
    </div>
    {modal && <AddEnvironmentModal {...modal} connectAvailable={data?.connectAvailable ?? false}
      onLinked={() => { setQuery(''); void refresh(); }} onClose={() => setModal(undefined)} />}
  </section>;
}
