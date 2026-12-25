import { BRAND, inGroup, type DashboardSnapshot, type MachineHealth, type T3Project } from '@dusk/shared';
import { onDuskComputer } from '@/lib/dusk-computer';
import type { ModelEffortSelection, ProviderCatalogEntry } from '@/lib/pr11-types';
import { reconcileSelectionWithCatalog, resolveWorkstreamEffort } from '../composer/ModelEffortPicker';
import { machineWords } from '../health/health-words';

/*
 * Where a new thread can start: the machines with their projects, what keeps a machine from taking one,
 * and what the window begins with.
 */

/** This computer while it is not in Connections. A thread starts there through its `t3` command. */
export const HERE = 'here';

export interface StartPlace {
  /** T3's ID of the machine, or `HERE`. */
  id: string;
  name: string;
  projects: readonly T3Project[];
  /** Why no thread can start there now: how the machine stands, and what to do about it. Null when one can. */
  closed: { state: string; line: string } | null;
}

/** A machine and one of its projects, by their IDs. Empty where none is picked. */
export interface Target {
  machineId: string;
  projectId: string;
}

function closedWords(machine: MachineHealth, projects: readonly T3Project[], otherProfile: boolean, hides: boolean): StartPlace['closed'] {
  const { name, state, reason, silent, thisDevice } = machine;
  // On this computer a thread also starts through the `t3` command, for which no connection is needed.
  if (thisDevice && projects.some(({ environmentId }) => !environmentId)) return null;
  if (state === 'connected') {
    if (projects.length) return null;
    // The page never hears of projects in a hidden group, so it cannot say that there are none.
    if (hides) return { state: 'No project to show', line: `T3 on ${name} has no project in the groups you show. Show a hidden one in Settings, or add a project there.` };
    return { state: 'No project yet', line: `T3 on ${name} has no project yet. Add one there, and it shows here.` };
  }
  const line = () => {
    if (state === 'read_only') return `${BRAND.name} can read ${name}, but not start threads there. Allow replies for it in Settings, Connections.`;
    if (state === 'off') return `${name} is turned off. Turn it on in Settings, Connections.`;
    if (thisDevice && otherProfile) return `${BRAND.name} was set up with another T3. Open that one again to start threads on ${name}.`;
    if (state === 'refused' && (silent || !thisDevice)) return `Connect ${name} again in Settings, Connections.`;
    if (!silent) return `${BRAND.name} is connecting to ${name}.`;
    if (thisDevice) return state === 'history' && reason ? reason : `T3 does not answer on ${name}. Open it there.`;
    return `${name} is offline. Your text stays here until it is back.`;
  };
  return { state: machineWords(machine, { otherProfile }).state, line: line() };
}

/**
 * Every machine with its projects, this computer first. `before` is what was listed until now: a machine
 * that does not answer names no project after the server itself has started again, and keeps the ones it had.
 */
export function startPlaces(
  { projects = [], t3, contextVisibility }: Pick<DashboardSnapshot, 'projects' | 't3' | 'contextVisibility'>,
  before: readonly StartPlace[] = [],
): StartPlace[] {
  const hidden = contextVisibility?.hiddenContextIds ?? [];
  const machines = t3?.machines ?? [];
  const here = machines.find(({ thisDevice }) => thisDevice)?.id ?? HERE;
  const on = (id: string) => {
    const listed = projects.filter((project) => (project.environmentId ?? here) === id);
    const answers = machines.find((machine) => machine.id === id)?.state === 'connected';
    if (listed.length || answers) return listed;
    // The group of one from before can be hidden since.
    return before.find((place) => place.id === id)?.projects.filter(({ groupId }) => !groupId || !hidden.includes(groupId)) ?? [];
  };
  const places = machines.map((machine): StartPlace => {
    const own = on(machine.id);
    return { id: machine.id, name: machine.name, projects: own, closed: closedWords(machine, own, t3?.otherProfile ?? false, hidden.length > 0) };
  });
  const own = here === HERE ? on(HERE) : [];
  const name = onDuskComputer() ? 'This computer' : `The computer ${BRAND.name} runs on`;
  return own.length ? [{ id: HERE, name, projects: own, closed: null }, ...places] : places;
}

/**
 * A picked machine and project as they are listed now. A computer gets its ID when it is put in Connections and loses it
 * when it is taken out, so there the project alone finds it too. No other machine stands in for one that is gone.
 */
export function findTarget(places: readonly StartPlace[], { machineId, projectId }: Target): { place: StartPlace | null; project: T3Project | null } {
  const find = (place: StartPlace) => place.projects.find(({ id }) => id === projectId) ?? null;
  const place = places.find(({ id }) => id === machineId)
    ?? places.find((one) => (!machineId || machineId === HERE || one.id === HERE) && find(one)) ?? null;
  return { place, project: place && find(place) };
}

/**
 * What an empty window begins with: where the last thread started, or the only project there is. With several
 * it picks none, because an agent in the wrong project is worse than one more press.
 */
export function firstTarget(places: readonly StartPlace[], filter: string, last: Target | null): Target {
  const open = places.filter(({ closed }) => !closed);
  const fitting = open.flatMap((place) => place.projects
    .filter((project) => inGroup(project, filter))
    .map(({ id, title }) => ({ machineId: place.id, projectId: id, title })));
  // T3 has a project of this name for threads that belong to none.
  const named = fitting.filter(({ title }) => title.toLowerCase() !== 'no project');
  const choices = named.length ? named : fitting;
  const found = fitting.find((target) => target.machineId === last?.machineId && target.projectId === last.projectId)
    ?? (choices.length === 1 ? choices[0] : null);
  const near = fitting.find(({ machineId }) => machineId === last?.machineId) ?? fitting[0];
  return { machineId: (found ?? near)?.machineId ?? (open[0] ?? places[0])?.id ?? '', projectId: found?.projectId ?? '' };
}

/**
 * What the window shows for what was picked. A picked project stays, with `keep` also when it is not listed any
 * more, because an agent may not start in another project than the words were typed for.
 */
export function shownTarget(places: readonly StartPlace[], picked: Target, filter: string, keep: boolean): Target {
  const { place, project } = findTarget(places, picked);
  const onlyMachine = place !== null && !picked.projectId;
  return keep || project || onlyMachine
    ? { machineId: place?.id ?? picked.machineId, projectId: picked.projectId }
    : firstTarget(places, filter, lastStart());
}

/** The project to show once another machine is picked: the one of the same title there, or its only one. */
export function projectOn(place: StartPlace, title: string | undefined): string {
  const same = place.projects.find((project) => project.title === title);
  return (same ?? (place.projects.length === 1 ? place.projects[0] : null))?.id ?? '';
}

/**
 * The plan, the model and the effort that T3 picks for a new thread in a project, or null when that is not known.
 * What the `t3` command picks is not.
 */
export function t3Plan(project: T3Project | null, plans: ProviderCatalogEntry[]): ModelEffortSelection | null {
  if (!project?.environmentId || !project.defaultModel) return null;
  const { defaultProvider, defaultModel, defaultOptions } = project;
  const plan = plans.find(({ providerId }) => providerId === defaultProvider);
  return plan ? {
    providerId: plan.providerId, model: defaultModel,
    ...resolveWorkstreamEffort({ activeProvider: defaultProvider, activeModel: defaultModel, activeOptions: defaultOptions }, plans),
  } : null;
}

/** A picked plan as the list has it now. The choice goes back to where it was before when it is gone. */
export function stillListed(picked: ModelEffortSelection | null, plans: ProviderCatalogEntry[]): ModelEffortSelection | null {
  if (!picked) return null;
  const { providerRemoved, providerId, model, effort, effortOptionId } = reconcileSelectionWithCatalog(plans, picked);
  return providerRemoved || !model ? null : { providerId, model, effort, effortOptionId };
}

const LAST_KEY = 'ci.last-start';

/** Where the last thread started from this browser. */
export function lastStart(): Target | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(LAST_KEY) ?? 'null') as Partial<Target> | null;
    return typeof kept?.machineId === 'string' && typeof kept.projectId === 'string' ? { machineId: kept.machineId, projectId: kept.projectId } : null;
  } catch {
    return null;
  }
}

/** Keeps the place alone. A form has the message too, and nothing of that stays in the browser. */
export function keepLastStart({ machineId, projectId }: Target): void {
  try {
    window.localStorage.setItem(LAST_KEY, JSON.stringify({ machineId, projectId }));
  } catch {
    // Without the note the next window just asks for the project again.
  }
}
