import { BRAND, t3Faults, type MachineHealth, type T3Fault, type T3Health } from '@dusk/shared';

/** How T3 and its machines stand, in words for a person. */

const { name } = BRAND;

export interface T3Words {
  title: string;
  line: string;
  /** The button to the part of Settings where it is fixed, when there is one. */
  fix?: { text: string; to: 'connections' };
}

export function t3Words(fault: T3Fault): T3Words {
  switch (fault.kind) {
    case 'missing':
      return {
        title: 'T3 is not connected', line: `${name} reads your agents from T3. Nothing new comes in until it is connected.`,
        fix: { text: 'Connect T3', to: 'connections' },
      };
    case 'other_profile':
      return {
        title: `${name} was set up with another T3`,
        line: `It reads nothing from the T3 on this computer. Open the other T3 again, or start ${name} with an empty inbox to use this one.`,
      };
    case 'silent': {
      const shown = fault.machine.state === 'history' ? 'Its threads show, but you cannot answer them. ' : '';
      return {
        title: `T3 on ${fault.machine.name} does not answer`,
        line: `${shown}If T3 is closed there, open it. ${name} connects by itself.`,
      };
    }
    case 'refused':
      return {
        title: `Connect ${fault.machine.name} again`,
        line: `${fault.machine.reason ?? 'Its T3 refused.'} Nothing new comes in from it until then.`,
        fix: { text: 'Connect it again', to: 'connections' },
      };
  }
}

/** `Laptop`, `Laptop and Attic`, `Laptop, Attic and Garage`. */
const list = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
/** The machines by name, or how many they are. */
const some = (machines: readonly MachineHealth[]) => (machines.length > 3 ? `${machines.length} machines` : list(machines.map((machine) => machine.name)));

/** Why nothing comes in from T3, and where that is fixed. */
export interface NothingComesIn extends T3Words {
  kind: 'fault' | 'connecting' | 'offline';
}

/** For an empty inbox: "caught up" is true only of what can be read. Null while T3 is connected. */
export function nothingComesIn(t3: T3Health | undefined): NothingComesIn | null {
  if (!t3 || t3.state === 'connected') return null;
  const [fault] = t3Faults(t3);
  if (fault) return { kind: 'fault', ...t3Words(fault) };
  if (t3.state === 'connecting') return { kind: 'connecting', title: 'Connecting to T3', line: 'This can take up to a minute.' };
  if (t3.machines.some((machine) => machine.state !== 'off')) {
    return { kind: 'offline', title: 'No machine is connected', line: 'Nothing new comes in from T3 until one of them is back.' };
  }
  return {
    kind: 'offline', title: 'Every machine is turned off', line: 'Nothing comes in from T3 until you turn one on.',
    fix: { text: 'Turn one on', to: 'connections' },
  };
}

/** The same while another machine still answers. One that must be connected again has a card that says so. */
export function offlineLine(t3: T3Health | undefined): string | null {
  const silent = t3?.machines.filter((machine) => machine.state === 'asleep' && machine.silent) ?? [];
  // This computer is on, so it is its T3 that is away.
  const [here, others] = [silent.filter((machine) => machine.thisDevice), silent.filter((machine) => !machine.thisDevice)];
  const [be, it] = others.length === 1 ? ['is', 'it'] : ['are', 'them'];
  return [
    ...here.map((machine) => `T3 on ${machine.name} does not answer, so nothing new comes in from it.`),
    ...(others.length > 0 ? [`${some(others)} ${be} offline, so nothing new comes in from ${it}.`] : []),
  ].join(' ') || null;
}
