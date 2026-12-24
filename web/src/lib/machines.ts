import { ROUTE_LABELS, type MachineState, type SetupMapMachine } from '@dusk/shared';

/*
 * How a machine stands, in the words setup and Connections share. The server decides the state, the
 * reason and what puts it right. These are only the words for them.
 */

const STATE_TEXT: Record<MachineState, string> = {
  ready: 'Not connected yet', connecting: 'Connecting…', connected: 'Connected',
  read_only: 'It can be read, but not answered.', history: 'Its threads show, but cannot be answered yet.',
  asleep: 'Asleep or offline.', refused: 'Not connected.', off: 'Turned off.',
};

/** The line under a machine's name: what keeps it from being connected, the route in use, or who knows it. */
export function machineText({ source, via, connection: { state, route, reason } }: Pick<SetupMapMachine, 'source' | 'via' | 'connection'>): string {
  if (reason) return reason;
  if (state === 'connected' && route && route !== 'local') return `Connected over ${ROUTE_LABELS[route]}`;
  if (state === 'ready' && source === 'tailnet') return 'Found through Tailscale';
  if (state === 'ready' && via) return `${via} links to it in T3`;
  return STATE_TEXT[state];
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

/** How many of the listed machines are connected, such as "1 of 3 connected". */
export function connectedCount(machines: readonly Pick<SetupMapMachine, 'connection'>[]): string {
  return `${machines.filter(isConnected).length} of ${machines.length} connected`;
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
