import { WORKSTREAM_STANDINGS } from '@dusk/shared';
import type { FoundWorkstream, WorkGroup, WorkstreamDismiss, WorkstreamsAnswer } from './types';

/**
 * What a change does to the list, so that it shows before the server has answered. Each one leaves a list alone
 * that has it already, because the server's own answer can come in before the change is taken off again.
 */
export type WorkEdit = (answer: WorkstreamsAnswer) => WorkstreamsAnswer;

/** Stands for a new group until the server has given it an ID. */
export const NEW_GROUP = 'new-group';

export const withRow = (id: string, change: Partial<FoundWorkstream>): WorkEdit => (answer) => ({
  ...answer, workstreams: answer.workstreams.map((row) => (row.id === id ? { ...row, ...change } : row)),
});

export const withGroup = (id: string, change: Partial<WorkGroup>): WorkEdit => (answer) => ({
  ...answer, groups: answer.groups.map((group) => (group.id === id ? { ...group, ...change } : group)),
});

export const intoNewGroup = (id: string, name: string): WorkEdit => (answer) => {
  const there = answer.groups.find((group) => group.name === name)?.id;
  const group: WorkGroup = { id: NEW_GROUP, name, hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 } };
  return withRow(id, { groupId: there ?? NEW_GROUP })(there ? answer : { ...answer, groups: [...answer.groups, group] });
};

const rank = ({ standing }: FoundWorkstream) => WORKSTREAM_STANDINGS.indexOf(standing);
const later = (a: string | null, b: string | null) => (a === null || (b !== null && b > a) ? b : a);

/** One workstream with everything of the other. The more pressing of the two says where it stands. */
function joined(row: FoundWorkstream, gone: FoundWorkstream): FoundWorkstream {
  const { standing, status, next } = rank(gone) < rank(row) ? gone : row;
  return {
    ...row, standing, status, next,
    pinned: row.pinned || gone.pinned,
    waitsOn: [...new Set([...row.waitsOn, ...gone.waitsOn])],
    asks: row.asks + gone.asks,
    askCards: [...row.askCards, ...gone.askCards],
    counts: {
      threads: row.counts.threads + gone.counts.threads,
      tasks: row.counts.tasks + gone.counts.tasks,
      pullRequests: row.counts.pullRequests + gone.counts.pullRequests,
    },
    places: [...row.places, ...gone.places],
    movedAt: later(row.movedAt, gone.movedAt),
  };
}

export const merged = (id: string, into: string): WorkEdit => (answer) => {
  const gone = answer.workstreams.find((row) => row.id === id);
  if (!gone || !answer.workstreams.some((row) => row.id === into)) return answer;
  return {
    ...answer,
    workstreams: answer.workstreams.filter((row) => row !== gone).map((row) => (row.id === into ? joined(row, gone) : row)),
  };
};

export const dismissed = (id: string, how: WorkstreamDismiss, at: string): WorkEdit => (answer) => {
  const gone = answer.workstreams.find((row) => row.id === id);
  if (!gone) return answer;
  const of = how.why === 'duplicate' ? how.of : null;
  const rest = of ? merged(id, of)(answer) : { ...answer, workstreams: answer.workstreams.filter((row) => row !== gone) };
  return { ...rest, dismissed: [{ id, name: gone.name, groupId: gone.groupId, why: how.why, of, at }, ...answer.dismissed] };
};

export const restored = (id: string): WorkEdit => (answer) => ({ ...answer, dismissed: answer.dismissed.filter((one) => one.id !== id) });
