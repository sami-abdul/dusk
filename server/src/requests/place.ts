import type { MachineWork } from '../t3-host/work-list.js';
import type { InboxCard, T3Project } from '../types.js';

/** The one that is there most often, the first of several, or null. */
function most(ids: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].reduce<[string | null, number]>((best, [id, count]) => (count > best[1] ? [id, count] : best), [null, 0])[0];
}

/**
 * The project of a machine where words on a card start an agent: the one where the work on it happens, or else where the
 * person wrote last. Null when they have to pick one themself. `projects` are those of the machine that the app shows, and
 * `threads` those that work on the tasks of the card, as `machine:thread`.
 */
export function projectFor(card: Pick<InboxCard, 'threadLink'>, threads: readonly string[], environmentId: string,
  projects: readonly T3Project[], machines: readonly MachineWork[]): string | null {
  const shown = new Set(projects.map(({ id }) => id));
  const own = machines.find((machine) => machine.environmentId === environmentId);
  const ofRepository = (key: string | undefined) => own?.projects.find(({ id, repository }) => shown.has(id) && repository && repository.key === key)?.id;
  // A project on another machine is the one of the same repository here.
  const projectOf = new Map<string, string | undefined>(machines.flatMap((machine) => {
    const known = new Map(machine.projects.map(({ id, repository }) => [id, machine === own ? id : ofRepository(repository?.key)]));
    return machine.threads.map(({ id, projectId }) => [`${machine.environmentId}:${id}`, known.get(projectId ?? '')] as const);
  }));
  const working = threads.flatMap((ref) => projectOf.get(ref) ?? []).filter((id) => shown.has(id));
  const link = card.threadLink?.toLowerCase() ?? '';
  const linked = own?.projects.find(({ id, repository }) => shown.has(id) && repository && link.startsWith(`https://${repository.key}/`));
  const last = own?.threads.filter(({ projectId, saidAt }) => saidAt && projectId && shown.has(projectId)).sort((a, b) => b.saidAt!.localeCompare(a.saidAt!))[0];
  return most(working) ?? linked?.id ?? last?.projectId ?? (projects.length === 1 ? projects[0].id : null);
}
