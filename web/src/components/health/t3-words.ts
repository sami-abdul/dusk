import { BRAND, t3Faults, type MachineHealth, type T3Fault, type T3Health } from '@dusk/shared';

/** How T3 and its machines stand, in words for a person: in Health and in an Inbox without cards. */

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
      // It was never let in, so opening it is not what puts it right.
      if (fault.machine.state === 'history' && fault.machine.reason) {
        return {
          title: `Threads on ${fault.machine.name} cannot be answered`,
          line: `They show, but ${name} cannot connect to T3 there. ${fault.machine.reason}`,
          fix: { text: 'Connect it', to: 'connections' },
        };
      }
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
export const some = (machines: readonly MachineHealth[]) =>
  (machines.length > 3 ? `${machines.length} machines` : list(machines.map((machine) => machine.name)));

const isOff = (machine: MachineHealth) => machine.state === 'off';

/** While no T3 is connected and that is no fault: one is on its way, or all of them are asleep or turned off. */
export function quietWords(t3: T3Health | undefined): Omit<T3Words, 'fix'> & { kind: 'connecting' | 'offline' } {
  if (!t3 || t3.state === 'connecting') return { kind: 'connecting', title: 'Connecting to T3', line: 'This can take up to a minute.' };
  return t3.machines.every(isOff)
    ? { kind: 'offline', title: 'Every machine is turned off', line: 'Nothing comes in from T3 until you turn one on.' }
    : { kind: 'offline', title: 'No machine is connected', line: 'Nothing new comes in from T3 until one of them is back.' };
}

/** Why nothing comes in from T3, and where that is fixed. */
export interface NothingComesIn extends T3Words {
  kind: 'fault' | 'connecting' | 'offline';
}

/**
 * For an empty Inbox: "caught up" is true only of what can be read. Null while T3 is connected, and on a computer that
 * never had one, where what the tools bring is all there is.
 */
export function nothingComesIn(t3: T3Health | undefined): NothingComesIn | null {
  if (!t3 || t3.state === 'connected' || t3.state === 'absent') return null;
  const [fault] = t3Faults(t3);
  // What still connects may be all that is missing. Another T3 on this computer stays in the way.
  if (fault && (t3.state !== 'connecting' || fault.kind === 'other_profile')) return { kind: 'fault', ...t3Words(fault) };
  const words = quietWords(t3);
  return words.kind === 'offline' && t3.machines.every(isOff) ? { ...words, fix: { text: 'Turn one on', to: 'connections' } } : words;
}

const them = (machines: readonly MachineHealth[]) => (machines.length === 1 ? 'it' : 'them');
const nothingFrom = (machines: readonly MachineHealth[], why: string) => machines.length > 0 && `${why}, so nothing new comes in from ${them(machines)}.`;

/** What does not come in while another machine still answers, and the button when the person has to do something. */
export function partlyMissing(t3: T3Health | undefined): Pick<T3Words, 'line' | 'fix'> | null {
  if (!t3) return null;
  // While another T3 is open on this computer, its own machine cannot answer.
  const silent = t3.machines.filter((machine) => machine.silent && !(machine.thisDevice && t3.otherProfile));
  const refused = silent.filter((machine) => machine.state === 'refused');
  const asleep = silent.filter((machine) => machine.state === 'asleep' && !machine.thisDevice);
  // This computer is on, so it is its T3 that is away.
  const closed = silent.filter((machine) => machine.state === 'asleep' && machine.thisDevice);
  const lines = [
    t3.otherProfile && `${name} was set up with another T3, so nothing comes in from the one on this computer.`,
    nothingFrom(closed, `T3 on ${some(closed)} does not answer`),
    nothingFrom(asleep, `${some(asleep)} ${asleep.length === 1 ? 'is' : 'are'} offline`),
    nothingFrom(refused, `${some(refused)} must be connected again`),
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return { line: lines.join(' '), ...(refused.length > 0 && { fix: { text: `Connect ${them(refused)} again`, to: 'connections' } }) };
}
