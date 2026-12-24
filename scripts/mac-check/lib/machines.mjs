/** Which Macs a run needs. Macs are scarce, so parts share one. */

/**
 * GitHub has few Apple silicon Macs to spare: a job for one often gets none. Intel Macs come sooner, and
 * nothing here differs between the two but Homebrew's folder and T3's download.
 */
const MAC = 'macos-26-intel';

/**
 * One machine per entry. Its parts run in this order, and a later one finds what an earlier one left. An
 * account gets five Macs at once and a run ends when one of its jobs waits too long, so one stays free for
 * others. A run that starts by itself leaves two of them, so what is `byHand` is not in it.
 */
const MACHINES = [
  { name: 'readme', parts: ['readme', 'newcomer'] },
  { name: 'service', parts: ['keep-running', 'commands', 'whatsapp', 'tools'] },
  { name: 'suite', parts: ['tests', 'sign-ins', 'voice'] },
  { name: 't3', parts: ['t3', 'linked', 'old-copy', 'tidying'], byHand: true },
];

export const PARTS = MACHINES.flatMap((machine) => machine.parts);
/** What a run has that starts by itself, after a change on main. */
export const BY_ITSELF = MACHINES.filter((machine) => !machine.byHand).flatMap((machine) => machine.parts);

/** The names in a list such as `readme,tests`. */
export const names = (list) => list.split(',').map((name) => name.trim()).filter(Boolean);

/** The machines for these parts, or for all when none is named. `mac` is the kind of Mac for all of them. */
export function machinesFor(wanted, mac) {
  const unknown = wanted.filter((name) => !PARTS.includes(name));
  if (unknown.length > 0) throw new Error(`There is no part named ${unknown.join(', ')}. The parts: ${PARTS.join(', ')}.`);
  return MACHINES.map((machine) => ({
    name: machine.name,
    mac: mac || MAC,
    parts: machine.parts.filter((part) => wanted.length === 0 || wanted.includes(part)).join(','),
  })).filter((machine) => machine.parts);
}
