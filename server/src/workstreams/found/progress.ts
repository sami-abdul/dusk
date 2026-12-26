import type { WorkBuild, WorkProgress } from '../../types.js';
import type { SourceIssue } from '../sources.js';
import { trackerTask, type Task } from './facts.js';
import type { FoundList, ListedWorkstream } from './look.js';
import { holdTasks } from './shares.js';
import { atOnce } from './slices.js';
import type { WorkSource } from './source.js';

export type Projects = Map<ListedWorkstream, Task[]>;
const cache = new WeakMap<FoundList, { places: Set<string>; whole: ReadonlyMap<string, readonly SourceIssue[]>; projects: Projects }>();
const tracker = (id: string) => /^(linear|plane):/.test(id);

/** Use the same parts of a project as the list does. The extra tasks never influence which workstreams the finder sees. */
export function projectsOf(list: FoundList, read: WorkSource['whole']): Projects {
  const known = cache.get(list);
  const places = known?.places ?? new Set(list.rows.flatMap(({ one }) => one.places.map(({ id }) => id).filter(tracker)));
  const whole = read(places);
  if (known && known.whole.size === whole.size && [...whole].every(([id, issues]) => known.whole.get(id) === issues)) return known.projects;
  const projects: Projects = new Map();
  cache.set(list, { places, whole, projects });
  if (!whole.size) return projects;
  const tasks = new Map<string, Task>();
  for (const [place, issues] of whole) {
    for (const issue of issues) {
      const task = trackerTask(list.facts, place.startsWith('linear:') ? 'linear' : 'plane', place, issue);
      tasks.set(task.id, task);
    }
  }
  for (const { one, share } of list.rows) {
    const ids = one.places.map(({ id }) => id).filter(tracker);
    if (ids.length && ids.every((id) => whole.has(id)) && share?.tasks.every(({ id }) => tasks.has(id))) projects.set(one, []);
  }
  // The finder picked open tasks. A thread can name a finished step of the same project, too.
  const holders = list.rows.map(({ one, share }) => {
    const places = one.places.map((place) => {
      if (place.part?.by !== 'chosen' || place.given) return place;
      const done = (share?.threads ?? []).flatMap((thread) => [...thread.tasks]).filter((id) => {
        const task = tasks.get(id);
        return task && !task.open && task.place === place.id;
      });
      return { ...place, tasks: [...place.tasks ?? [], ...done] };
    });
    return { ...one, places, one };
  });
  const held = atOnce(holdTasks({ ...list.work, tasks }, holders));
  for (const [id, rows] of held) for (const row of rows) projects.get(row.one)?.push(tasks.get(id)!);
  return projects;
}

/** Count each step once. A cancelled task never adds to the denominator, even if it had no steps. */
export function progressOf(tasks: readonly Task[] | undefined, builds: readonly WorkBuild[]): WorkProgress | null {
  if (!tasks) return null;
  const parents = new Set(tasks.flatMap(({ tracker, issue }) => issue.parent ? [`${tracker}:${issue.parent}`] : []));
  const review = new Set(builds.filter(({ stage }) => stage === 'review').map(({ taskId }) => taskId));
  const progress = { all: 0, done: 0, review: 0, moving: 0 };
  for (const { id, issue } of tasks) {
    if (parents.has(id) || issue.stateGroup === 'cancelled') continue;
    progress.all++;
    if (issue.stateGroup === 'completed') progress.done++;
    else if (review.has(issue.id) || /\breview\b/i.test(issue.stateName)) progress.review++;
    else if (issue.stateGroup === 'started') progress.moving++;
  }
  return progress;
}
