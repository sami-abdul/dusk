import { ROUTE_KINDS, ROUTE_LABELS, type MachineState, type RouteKind, type SetupMapMachine } from '@dusk/shared';

/*
 * How a machine stands, in the words setup and Connections share. The server decides the state, the
 * reason and what puts it right. These are only the words for them.
 */

const STATE_TEXT: Record<MachineState, string> = {
  ready: 'Not connected yet', connecting: 'Connecting…', connected: 'Connected',
  read_only: 'It can be read, but not answered.', history: 'Its threads show, but cannot be answered yet.',
  asleep: 'Asleep, offline, or T3 is closed there.', refused: 'Not connected.', off: 'Turned off.', absent: 'No T3 Code here.',
};

const routeNames = (kinds: readonly RouteKind[]) => kinds.map((kind) => ROUTE_LABELS[kind]).join(' or ');

/**
 * The route in use, and what happens when it stops or a better one answers. Null for a machine that
 * uses none, and for this device, which has only one.
 */
export function wayText({ state, route, reserve = [], better }: SetupMapMachine['connection']): string | null {
  if (!route || route === 'local') return null;
  const then = [
    // A better one that answers already is the first to take over, for the moment until it is in use.
    ...reserve.length && !(better && reserve.includes(better)) ? [`${routeNames(reserve)} takes over if that stops.`] : [],
    ...better ? [`Switches to ${ROUTE_LABELS[better]} when that answers.`] : [],
  ];
  return `${state === 'connected' ? 'Connected' : 'Read'} over ${ROUTE_LABELS[route]}${then.length ? `. ${then.join(' ')}` : ''}`;
}

/**
 * How one press will reach a machine T3 links to, from the addresses T3 has for it. T3 does not know
 * whether T3 Connect is on there. The machine says so itself once it is connected.
 */
function connectsOver(routes: SetupMapMachine['routes']): string | null {
  const kinds = ROUTE_KINDS.filter((kind) => routes.some((route) => route.kind === kind));
  if (!kinds.length) return null;
  return `Connects over ${routeNames(kinds)}.${kinds.includes('t3_connect') ? '' : ' After that, T3 Connect works too, if it is turned on there.'}`;
}

/** The line under a machine's name: what keeps it from being connected, how it is reached, or who knows it. */
export function machineText({ source, via, routes, connection }: Pick<SetupMapMachine, 'source' | 'via' | 'routes' | 'connection'>): string {
  const { state, reason, fix } = connection;
  if (reason) return reason;
  const way = state === 'connected' && wayText(connection);
  if (way) return way;
  if (state === 'ready' && source === 'tailnet') return 'Found through Tailscale';
  if (state === 'ready' && via) return `${via} links to it in T3`;
  return (state === 'ready' && source === 'linked' && fix === 'press' && connectsOver(routes)) || STATE_TEXT[state];
}

/** What a machine's one button says, or null when nothing here puts it right. */
export function machineButton({ paired, connection: { state, fix } }: Pick<SetupMapMachine, 'paired' | 'connection'>): string | null {
  if (fix === 'link') return 'Pair with a link';
  if (fix !== 'press') return null;
  if (state === 'ready') return 'Connect';
  if (state === 'read_only') return 'Allow replies';
  return paired && state === 'refused' ? 'Connect again' : 'Try again';
}

/** Whether its threads are read and can be answered. */
export const isConnected = ({ connection }: Pick<SetupMapMachine, 'connection'>) => connection.state === 'connected';

/** Whether its threads are read, answered or not. */
export const isRead = ({ connection }: Pick<SetupMapMachine, 'connection'>) =>
  ['connected', 'read_only', 'history'].includes(connection.state);

export const isConnecting = ({ connection }: Pick<SetupMapMachine, 'connection'>) => connection.state === 'connecting';

/** Whether this is the computer the app runs on, without a T3 and never connected to one. */
export const isAbsent = ({ connection }: Pick<SetupMapMachine, 'connection'>) => connection.state === 'absent';

/** How many of the listed machines are connected, such as "1 of 3 connected". A computer without a T3 has nothing to connect. */
export function connectedCount(machines: readonly Pick<SetupMapMachine, 'connection'>[]): string {
  return `${machines.filter(isConnected).length} of ${machines.filter((one) => !isAbsent(one)).length} connected`;
}

/** Where the person makes a pairing link or code, on the machine itself, and what to do with it. */
export const pairingSteps = (kind: 'link' | 'code', label = 'that machine') =>
  `In T3 on ${label}, open Settings, Sharing & access, and create a pairing ${kind} with Standard permissions. ` +
  (kind === 'link' ? 'Paste it here.' : "Enter it here with the machine's address.");

/** The machines a search finds, by their own name or the name of the machine that links to them. */
export function findMachines(machines: readonly SetupMapMachine[], search: string): SetupMapMachine[] {
  const query = search.toLowerCase().trim();
  const here = machines.find((m) => m.source === 'this_device')?.label ?? '';
  return machines.filter((m) => [m.label, m.source === 'linked' ? m.via ?? here : ''].some((name) => name.toLowerCase().includes(query)));
}
