import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Cloud, Laptop, List, Map as MapIcon, Network, Plus, RefreshCw, Search, Waypoints } from 'lucide-react';
import { BRAND, ROUTE_KINDS, ROUTE_LABELS } from '@dusk/shared';
import { Button } from '@/components/ui/button';
import { Tabs, TabsItem, TabsPanel } from '@/components/ui/tabs';
import { useMachines } from '@/hooks/use-machines';
import { onDuskComputer } from '@/lib/dusk-computer';
import { environmentsApi as api, saidByServer, type MachineList, type RouteKind } from '@/lib/environments-api';
import { connectedCount, findMachines, isAbsent } from '@/lib/machines';
import { cn } from '@/lib/utils';
import { EnvironmentsListView, MachineButton, MachineName, type Controls, type Row } from './EnvironmentsListView';
import { AddEnvironmentModal, type PairOptions } from './AddEnvironmentModal';
import { NoT3Here } from './NoT3Here';
import './environments.css';

const icons = { local: Laptop, lan: Network, tailscale: Waypoints, t3_connect: Cloud };
const curve = (x1: number, y1: number, x2: number, y2: number) =>
  'M' + x1 + ' ' + y1 + ' C' + (x1 + x2) / 2 + ' ' + y1 + ' ' + (x1 + x2) / 2 + ' ' + y2 + ' ' + x2 + ' ' + y2;

/** The room between two cards, and how high one counts until it is drawn. */
const CARD_GAP = 36;
const CARD_HEIGHT = 60;
const ROUTE_HEIGHT = 76;

/** Where the middle of each card sits, for cards of these heights, and how high that makes the map. */
export function placeCards(heights: readonly number[]): { middles: number[]; height: number } {
  const all = heights.reduce((sum, own) => sum + own + CARD_GAP, 0);
  const height = Math.max(350, all + 32);
  let top = (height - all) / 2;
  const middles = heights.map((own) => {
    top += own + CARD_GAP;
    return top - (own + CARD_GAP) / 2;
  });
  return { middles, height };
}

/** How high each card in the map is drawn, which depends on its words and on the width of the window. */
function useCardHeights(map: RefObject<HTMLElement | null>, ids: string): readonly number[] {
  const [heights, setHeights] = useState<readonly number[]>([]);
  const measure = useCallback(() => {
    const now = [...map.current?.querySelectorAll<HTMLElement>('.env-machine') ?? []].map((card) => card.offsetHeight);
    setHeights((before) => (before.join() === now.join() ? before : now));
  }, [map]);
  // Before the browser shows what changed, so no card is ever seen on another.
  useLayoutEffect(measure);
  useEffect(() => {
    const watching = new ResizeObserver(measure);
    map.current?.querySelectorAll('.env-machine').forEach((card) => watching.observe(card));
    return () => watching.disconnect();
  }, [map, ids, measure]);
  return heights;
}

/** This device, the routes its machines have, and the machines. One that is not connected has no line. */
function Topology({ rows, controls, details }: { rows: Row[]; controls: Controls; details(row: Row): void }) {
  const kinds = ROUTE_KINDS.filter((kind) => rows.some(({ view }) => view?.routes.some((route) => route.kind === kind)));
  const inUse = ({ machine }: Row) => machine.connection.route;
  const active = new Set(rows.map(inUse));
  const map = useRef<HTMLDivElement>(null);
  const heights = useCardHeights(map, rows.map(({ machine }) => machine.environmentId).join());
  const { middles, height } = placeCards(rows.map((_, index) => heights[index] ?? CARD_HEIGHT));
  /** How far from the middle a route sits, in rows. */
  const routeAt = (index: number) => index - (kinds.length - 1) / 2;
  const lines = (size: 'wide' | 'narrow') => {
    const mid = height / 2;
    const routeY = (kind: RouteKind) => mid + routeAt(kinds.indexOf(kind)) * ROUTE_HEIGHT;
    const [from, to] = size === 'narrow' ? [180, 555] : [415, 715];
    const drawn: { key: string; active: boolean; d: string }[] = kinds.map((kind) => ({
      key: kind, active: active.has(kind), d: size === 'narrow' ? 'M180 0 V' + routeY(kind) : curve(105, mid, from, routeY(kind)),
    }));
    rows.forEach((row, index) => row.view?.routes.forEach(({ kind }) => drawn.push({
      key: row.machine.environmentId + ':' + kind, active: inUse(row) === kind,
      d: curve(from, routeY(kind), to, middles[index]),
    })));
    return <svg className={'env-' + size} aria-hidden viewBox={'0 0 1000 ' + height} preserveAspectRatio="none">
      {drawn.sort((a, b) => Number(a.active) - Number(b.active)).map((line) =>
        <path key={line.key} d={line.d} data-active={line.active} vectorEffect="non-scaling-stroke" />)}
    </svg>;
  };
  return <div className="env-plot" data-environments-map>
    <div className="env-source"><span>{BRAND.name} runs here</span><strong><Laptop size={17} />This device</strong></div>
    <div ref={map} className="env-graph" style={{ height }}>
      {lines('wide')}{lines('narrow')}
      {kinds.map((kind, index) => {
        const Icon = icons[kind];
        return <div className="env-route" data-active={active.has(kind)} key={kind} style={{ '--at': routeAt(index) } as CSSProperties}>
          <Icon size={16} />{ROUTE_LABELS[kind]}
        </div>;
      })}
      {rows.map((row, index) => <div key={row.machine.environmentId} className="env-machine" style={{ top: middles[index] }}
        data-loose={!inUse(row) || undefined} tabIndex={-1}>
        {row.view ? <button type="button" className="env-detail" aria-label={'Settings of ' + row.machine.label} onClick={() => details(row)}>
          <MachineName row={row} />
        </button> : <span className="env-detail"><MachineName row={row} /></span>}
        <MachineButton machine={row.machine} controls={controls} />
      </div>)}
    </div>
  </div>;
}

/** Settings, Connections: every T3 machine this app can see, as a map or as a list with their settings. */
export function EnvironmentsMapView() {
  const machines = useMachines(true);
  const [mode, setMode] = useState(0);
  const [list, setList] = useState<MachineList>();
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<PairOptions>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const sequence = useRef(0);
  const { machines: all, lost, note, looking, scanning, reload } = machines;
  // The routes and settings of connected machines come from their own list, read with every new state.
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    const next = await api.list().catch(() => null);
    if (next && current === sequence.current) setList(next);
  }, []);
  useEffect(() => {
    if (all) void refresh();
  }, [all, refresh]);
  useEffect(() => () => { sequence.current++; }, []);
  const controls: Controls = {
    busy, add: setModal, say: setSaid,
    connect: (id) => { setError(''); setSaid(null); machines.connect([id]); },
    run(action) {
      if (busy) return;
      setBusy(true);
      setError('');
      setSaid(null);
      void action().catch((err) => setError(saidByServer(err))).finally(() => { setBusy(false); reload(); });
    },
  };
  // A computer without a T3 is no machine of the list. One line under it says how it gets one.
  const without = all?.find(isAbsent);
  const listed = all?.filter((machine) => machine !== without) ?? [];
  const nothing = without !== undefined && listed.length === 0;
  const rows: Row[] = findMachines(listed, query)
    .map((machine) => ({ machine, view: list?.environments.find((view) => view.id === machine.environmentId) }));
  const none = <p className="py-10 text-center">No machine has that name.</p>;
  const warning = lost ? `${BRAND.name} does not answer. It is asked again every few seconds.` : error || note;
  return <section className="env-view" aria-labelledby="env-heading">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="env-heading" className="text-lg font-semibold text-ink">Your T3 machines</h2>
        {all && !nothing && <p className="mt-0.5 tabular-nums" role="status">{connectedCount(all)}</p>}
      </div>
      {!nothing && <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="compact" leadingIcon={RefreshCw} disabled={busy}
          onClick={() => {
            setChecking(true);
            controls.run(() => api.probeAll().finally(() => setChecking(false)));
          }}>{checking ? 'Checking…' : 'Check again'}</Button>
        <Button type="button" variant="primary" size="compact" leadingIcon={Plus} data-add-environment
          onClick={() => setModal({})}>Add a machine</Button>
      </div>}
    </header>
    {!nothing && <div className="my-5 flex flex-wrap items-center justify-between gap-3">
      <Tabs selectedIndex={mode} onSelect={setMode} idPrefix="env-mode" aria-label="Show the machines as" size="compact">
        <TabsItem index={0} label="Map" icon={MapIcon} /><TabsItem index={1} label="List" icon={List} />
      </Tabs>
      <label className="env-search"><Search size={15} />
        <input type="search" value={query} aria-label="Find a machine" placeholder="Find a machine" onChange={(e) => setQuery(e.target.value)} />
      </label>
    </div>}
    {warning && <p role="alert" className={cn('mb-4 text-[var(--u-urgent-ink)]', nothing && 'mt-5')}>{warning}</p>}
    {said && <p role="status" className="mb-4">{said}</p>}
    {!all && !lost && <p role="status">Looking for your T3…</p>}
    {all && !nothing && <>
      <TabsPanel index={0} selectedIndex={mode} idPrefix="env-mode">
        {rows.length ? <Topology rows={rows} controls={controls} details={(row) => { setQuery(row.machine.label); setMode(1); }} /> : none}
      </TabsPanel>
      <TabsPanel index={1} selectedIndex={mode} idPrefix="env-mode">
        {rows.length ? <EnvironmentsListView rows={rows} controls={controls} /> : none}
      </TabsPanel>
      {looking && <p role="status" className="mt-4">Looking for the machines your T3 links to…</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p>{mode === 0 ? 'A green line is the route in use.'
          : `${BRAND.name} finds a machine's addresses by itself and uses the best that answers: Tailscale, then LAN, then T3 Connect.`}</p>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {machines.tailscale && <button type="button" className="env-link" disabled={scanning} onClick={machines.scan}>
            {scanning ? 'Looking through Tailscale…' : 'Look for more through Tailscale'}</button>}
          <button type="button" className="env-link" onClick={() => setModal({ several: true })}>Add several pairing links…</button>
        </div>
      </div>
    </>}
    {without && <NoT3Here name={onDuskComputer() ? null : without.label} t3={machines.t3}
      onPair={listed.some((machine) => machine.paired) ? undefined : () => setModal({})} />}
    {modal && <AddEnvironmentModal {...modal} pair={machines.pair} onClose={(added) => {
      // A search still open could hide the machine that was just added.
      if (added) setQuery('');
      setModal(undefined);
    }} />}
  </section>;
}
