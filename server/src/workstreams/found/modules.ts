import { aboutTask, NO_BUILDS, threadBuild } from '@dusk/shared/types';
import { webUrl } from '../../pulls/words.js';
import type { WorkBuild, WorkBuildChange, WorkModule } from '../../types.js';
import type { Task } from './facts.js';
import type { Listed } from './look.js';
import { plainKey } from './names.js';
import { progressOf } from './progress.js';
import { cut } from './standing.js';

// One pull request can be part of two workstreams, with a different task in each.
export const moveKey = (workstream: string, build: string) => JSON.stringify([workstream, build]);

/** Group the panel only. The list has already counted these tasks. */
export function modulesOf({ one, share }: Listed, whole: Task[] | undefined, moves: ReadonlyMap<string, WorkBuildChange>, builds: WorkBuild[]) {
  const modules = new Map<string, WorkModule>();
  const byTask = new Map<string, string>();
  const byThread = new Map<string, string>();
  const tasks = whole ?? share?.tasks ?? [];
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const parents = new Set(tasks.flatMap(({ tracker, issue }) => issue.parent ? [`${tracker}:${issue.parent}`] : []));
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    const { issue, tracker } = task;
    let top = task;
    const seen = new Set([task]);
    while (top.issue.parent) {
      const next = byId.get(`${tracker}:${top.issue.parent}`);
      if (!next || seen.has(next)) break;
      top = next;
      seen.add(top);
    }
    let id: string;
    if (parents.has(top.id)) {
      const root = top.issue;
      id = aboutTask(root);
      modules.set(id, { id, kind: 'task', name: cut(root.title) || root.issueKey, ref: root.issueKey, url: webUrl(root.url), progress: null, stages: { ...NO_BUILDS } });
    } else if (issue.milestone && plainKey(issue.milestone.name) !== plainKey(one.name)) {
      const kind = tracker === 'linear' ? 'milestone' : 'module';
      id = `${kind}:${issue.milestone.id}`;
      modules.set(id, { id, kind, name: cut(issue.milestone.name), ref: null, url: null, progress: null, stages: { ...NO_BUILDS } });
    } else continue;
    byTask.set(issue.id, id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(task);
  }
  if (whole) for (const [id, group] of groups) modules.get(id)!.progress = progressOf(group, builds);
  if (!tasks.length && !one.places.some(({ id }) => /^(linear|plane):/.test(id))) {
    for (const { ref, title, own, followers } of share?.threads ?? []) {
      if (!own || followers < 2) continue;
      const id = threadBuild(ref);
      modules.set(id, { id, name: cut(title), kind: 'thread', ref: null, url: null, stages: { ...NO_BUILDS }, progress: null });
      byThread.set(ref, id);
    }
    for (const { ref, leader } of share?.threads ?? []) if (leader && byThread.has(leader)) byThread.set(ref, byThread.get(leader)!);
  }
  const grouped = builds.map((build) => {
    const pick = moves.get(moveKey(one.id, build.id));
    const id = pick && 'module' in pick ? pick.module
      : build.taskId ? byTask.get(build.taskId) : pick ? null : byThread.get(build.agents[0]?.ref);
    const part = id ? modules.get(id) : null;
    if (part) part.stages[build.stage]++;
    return { ...build, module: part?.id ?? null };
  });
  return { modules: [...modules.values()], byTask, builds: grouped };
}
