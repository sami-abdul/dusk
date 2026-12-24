import { BRAND } from '@dusk/shared';
import type { FoundWorkstream, WorkGroup, WorkstreamsAnswer, WorkstreamSource } from '@/lib/types';

/** The found workstreams in order and in words, the same in setup and on the Workstreams page. */

/** "1 task", "3 tasks". */
export const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;
const some = (count: number, one: string): string[] => (count > 0 ? [counted(count, one)] : []);
/** "Studio", "Studio and Laptop", "Studio, Laptop and Tower". */
export const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** "12 threads · 4 pull requests · 6 tasks". What there is none of is left out. */
export function countsText({ threads, pullRequests, tasks }: FoundWorkstream['counts']): string {
  return [...some(threads, 'thread'), ...some(pullRequests, 'pull request'), ...some(tasks, 'task')].join(' · ') || 'Nothing open';
}

/** What belongs to a group and to none of its workstreams: "1 task and 2 pull requests without a workstream". Null when nothing does. */
export function looseText({ tasks, pullRequests }: WorkGroup['loose']): string | null {
  const parts = [...some(tasks, 'task'), ...some(pullRequests, 'pull request')];
  return parts.length ? `${listed(parts)} without a workstream` : null;
}

export interface GroupedWork {
  group: WorkGroup;
  rows: FoundWorkstream[];
}

/** The list as it is shown, in the server's order. A group with nothing in it is left out. */
export function arrangeWork({ groups, workstreams }: Pick<WorkstreamsAnswer, 'groups' | 'workstreams'>): {
  shown: GroupedWork[];
  /** What the person hid: whole groups, and single workstreams of the groups that are shown. */
  hidden: { groups: GroupedWork[]; workstreams: FoundWorkstream[] };
} {
  const of = (group: WorkGroup): GroupedWork => ({ group, rows: workstreams.filter((one) => one.groupId === group.id && (group.hidden || !one.hidden)) });
  const seen = new Set(groups.filter((group) => !group.hidden).map((group) => group.id));
  return {
    shown: groups.filter((group) => !group.hidden).map(of).filter(({ group, rows }) => rows.length > 0 || looseText(group.loose)),
    hidden: {
      groups: groups.filter((group) => group.hidden).map(of).filter(({ group, rows }) => rows.length > 0 || looseText(group.loose)),
      workstreams: workstreams.filter((one) => one.hidden && seen.has(one.groupId)),
    },
  };
}

/** "1 group and 2 workstreams hidden". Null when nothing is. */
export function hiddenText({ groups, workstreams }: ReturnType<typeof arrangeWork>['hidden']): string | null {
  const parts = [...some(groups.length, 'group'), ...some(workstreams.length, 'workstream')];
  return parts.length ? `${listed(parts)} hidden` : null;
}

/** Which threads the numbers count, for somebody who knows that T3 has many more. Null while no such number shows. */
export function threadsText(work: readonly GroupedWork[]): string | null {
  return work.some(({ rows }) => rows.some(({ counts }) => counts.threads > 0))
    ? 'Only your own open threads count, not settled ones or those that agents started.' : null;
}

/** The machines whose work is not in the list. Null when there are none. */
export function missingText(missing: readonly string[]): string | null {
  if (!missing.length) return null;
  return missing.length === 1
    ? `${missing[0]} has not sent its threads yet. Its work comes in as soon as they are here.`
    : `${listed(missing)} have not sent their threads yet. Their work comes in as soon as they are here.`;
}

const TOOL_NAMES: Record<WorkstreamSource, string> = { github: 'GitHub', linear: 'Linear', plane: 'Plane' };

/** The tools whose last read failed, in a line for each thing that helps. */
export function toolTexts({ unavailable, signedOut = [] }: WorkstreamsAnswer['tools']): string[] {
  const named = (tools: readonly WorkstreamSource[]) => listed(tools.map((tool) => TOOL_NAMES[tool]));
  const later = unavailable.filter((tool) => !signedOut.includes(tool));
  return [
    ...(signedOut.length ? [`${named(signedOut)} ${signedOut.length === 1 ? 'waits' : 'wait'} for a new sign-in. The work from there may be old or missing.`] : []),
    ...(later.length ? [`${named(later)} could not be read just now. The work from there may be old or missing. ${BRAND.name} tries again by itself.`] : []),
  ];
}

/** Two names a person would call the same. */
export const sameName = (a: string, b: string): boolean => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
/** Whether a name has what was typed anywhere in it. */
export const matches = (name: string, typed: string): boolean => name.toLocaleLowerCase().includes(typed.trim().toLocaleLowerCase());
