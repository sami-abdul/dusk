import { BRAND } from '@dusk/shared';
import type { DismissedWorkstream, FoundWorkstream, WorkGroup, WorkstreamsAnswer, WorkstreamSource } from '@/lib/types';
import { TOOL_NAMES, counted, dismissedWords, looseLine } from '@/lib/workstreams-words';

/** What the Workstreams step of setup shows, and its sentences. No screen. */

/** "Studio", "Studio and Laptop", "Studio, Laptop and Tower". */
const listed = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// ---- What it shows ----

export interface GroupedWork {
  group: WorkGroup;
  rows: FoundWorkstream[];
}

/** What the person took out of the list. `what` is the line under its name. */
export interface AwayWork {
  dismissed: { one: DismissedWorkstream; what: string }[];
  groups: { one: WorkGroup; what: string }[];
}

/** The list in the server's order. A group with nothing in it is left out. */
export function arrangeWork({ groups, workstreams, dismissed }: Pick<WorkstreamsAnswer, 'groups' | 'workstreams' | 'dismissed'>): { shown: GroupedWork[]; away: AwayWork } {
  const filled = groups
    .map((group) => ({ group, rows: workstreams.filter(({ groupId }) => groupId === group.id) }))
    .filter(({ group, rows }) => rows.length > 0 || looseLine(group.loose));
  const nameIn = (list: readonly { id: string; name: string }[], id: string) => list.find((one) => one.id === id)?.name;
  const nameOf = (id: string) => nameIn(workstreams, id) ?? nameIn(dismissed, id);
  return {
    shown: filled.filter(({ group }) => !group.hidden),
    away: {
      dismissed: dismissed.map((one) => ({ one, what: [nameIn(groups, one.groupId), dismissedWords(one, nameOf)].filter(Boolean).join(' · ') })),
      groups: filled.filter(({ group }) => group.hidden).map(({ group, rows }) => ({ one: group, what: rows.length > 0 ? `Group with ${counted(rows.length, 'workstream')}` : 'Group' })),
    },
  };
}

// ---- What it says ----

/** `cleared`: there is nothing but what the person took out of the list. */
export type WorkView = 'loading' | 'unread' | 'finding' | 'unfound' | 'empty' | 'cleared' | 'list';

/**
 * Where the person has T3: on this computer, only on others that are connected here, or nowhere. The plans come from T3 on
 * this computer, the threads from all of them. Nothing is said of what somebody does not have.
 */
export type WhereT3 = 'here' | 'elsewhere' | 'none';

/** The title and the copy. `sorting` is the plan that sorts just now. */
export function wordsFor(view: WorkView, live: boolean, sorting: string | null, t3: WhereT3): { title: string; copy: string } {
  switch (view) {
    case 'loading':
    case 'finding':
      return {
        title: 'Finding your workstreams',
        copy: `${BRAND.name} looks through your ${t3 === 'none' ? '' : 'threads, projects, '}pull requests and tasks. You can go on, the list fills by itself.`,
      };
    case 'unread':
      return { title: 'Your workstreams could not be read', copy: 'Press Try again, or Continue to go on without them for now.' };
    case 'unfound':
      return { title: 'Your workstreams could not be found', copy: `${live ? 'Press Look again, or ' : ''}Continue to go on without them for now.` };
    case 'empty':
      return { title: 'No workstreams yet', copy: 'You can go on. Workstreams appear by themselves as soon as there is work.' };
    case 'cleared':
      return { title: 'No workstream is left', copy: 'You can go on. New work comes up by itself, and you can bring back what you took out.' };
    case 'list':
      return {
        title: "Here's what you're working on",
        copy: !live ? 'This is a preview, so nothing changes here.'
          : sorting ? `${sorting} is still sorting, so names and groups can change in a moment. You can go on.`
            : `Press a name to change it. The cross dismisses a workstream, and you can bring it back any time. The dots let you move it, merge it or tell ${BRAND.name} more about it.`,
      };
  }
}

/**
 * Why no plan sorted the list. Null when one did, while one sorts, or while nobody can tell. `ended` is what the last look
 * of this visit came to. Where that says nothing, setup knows it of a person who goes on `without` a plan. That there was
 * no T3 to have one is nothing to say, and may be over by now.
 */
export function whyNoPlan({ state, by }: WorkstreamsAnswer['finding'], ended: WorkstreamsAnswer['finding'] | null, without: boolean): WorkstreamsAnswer['finding']['reason'] {
  if (state === 'asking') return null;
  const said = ended?.reason === 'no_t3' ? null : ended?.reason;
  return said ?? (by === 'rules' && without ? 'no_plan' : null);
}

/** The same in words. `planName` is the plan the person agreed to in setup. */
export function reasonText(why: WorkstreamsAnswer['finding']['reason'], { state, note }: WorkstreamsAnswer['finding'], planName: string | null): string | null {
  // A plan sorted the list before, and it stands until one sorts again
  const before = state === 'failed' ? 'This is the list from before.' : null;
  switch (why) {
    case null:
      return null;
    case 'no_plan':
      // One was picked, and the note says what is wrong with it.
      if (note && (planName || before)) return `${note} ${before ?? 'For now the list goes by T3 project.'}`;
      return `Without a plan, ${BRAND.name} can only sort by T3 project. You can add one later in Settings.`;
    case 'not_agreed':
      // The plan of the finding is the one that sorted the list before, which can be another one
      return `${planName ?? 'Your plan'} sorts your work as soon as you agree to it. ${before ?? 'Until then the list goes by T3 project.'}`;
    default:
      return [note ?? 'No plan could sort your work this time.', before].filter(Boolean).join(' ');
  }
}

const some = (count: number, one: string): string[] => (count > 0 ? [counted(count, one)] : []);

/** "12 threads · 4 pull requests · 6 tasks". What there is none of is left out. */
export const countsText = ({ threads, pullRequests, tasks }: FoundWorkstream['counts']): string =>
  [...some(threads, 'thread'), ...some(pullRequests, 'pull request'), ...some(tasks, 'task')].join(' · ') || 'Nothing open';

/** "2 dismissed and 1 hidden group". Null when nothing was taken out. */
export const awayText = ({ dismissed, groups }: AwayWork): string | null =>
  listed([...(dismissed.length > 0 ? [`${dismissed.length} dismissed`] : []), ...some(groups.length, 'hidden group')]) || null;

/** What came of a change, in whole sentences. */
export const noteText = ({ title, description }: { title: string; description?: string }): string =>
  [title, description ?? ''].filter(Boolean).map((text) => (/[.!?]$/.test(text) ? text : `${text}.`)).join(' ');

/** Which threads the numbers count, for somebody who knows that T3 has many more. Null while no such number shows. */
export const threadsText = (work: readonly GroupedWork[]): string | null =>
  (work.some(({ rows }) => rows.some(({ counts }) => counts.threads > 0))
    ? 'Only your own open threads count, since they say what you work on. Settled ones and those that agents started stay out.' : null);

/** The machines that have not sent their threads since Dusk started. Null when there are none. */
export function missingText(missing: readonly string[]): string | null {
  if (missing.length === 0) return null;
  return missing.length === 1
    ? `${missing[0]} has not sent its threads yet. Until then its work may be old or missing.`
    : `${listed(missing)} have not sent their threads yet. Until then their work may be old or missing.`;
}

/** The tools whose last read failed, in a line for each thing that helps. */
export function toolTexts({ unavailable, signedOut = [] }: WorkstreamsAnswer['tools']): string[] {
  const named = (tools: readonly WorkstreamSource[]) => listed(tools.map((tool) => TOOL_NAMES[tool]));
  const later = unavailable.filter((tool) => !signedOut.includes(tool));
  return [
    ...(signedOut.length > 0 ? [`${named(signedOut)} ${signedOut.length === 1 ? 'waits' : 'wait'} for a new sign-in. The work from there may be old or missing.`] : []),
    ...(later.length > 0 ? [`${named(later)} could not be read just now. The work from there may be old or missing. ${BRAND.name} tries again by itself.`] : []),
  ];
}
