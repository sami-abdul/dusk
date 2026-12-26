import { BRAND, WORK_NAME_MAX, WORKSTREAM_STANDINGS } from '@dusk/shared';
import { compareWhenPoints } from '@dusk/shared/when-needed';
import { capital } from './comms-words';
import { quoted } from './finished-card';
import { changeWorkGroup, changeWorkstream, dismissWorkstream, mergeWorkstream, movePlace, restoreWorkstream, seenFinished } from './found-workstreams-api';
import type {
  DismissedWorkstream, FinishedWork, FoundWorkstream, WorkGroup, WorkPlace, WorkstreamDismiss, WorkstreamsAnswer, WorkstreamsChanged, WorkstreamStanding,
} from './types';
import { AGENT_HAS_IT, GOES_ON } from './workstreams-words';

/** What a person changes in their work. No screen. */

// ---- What it does to the list, so that it shows before the server has answered ----

/** Each one leaves a list alone that has it already, because the server's own answer can come in before it is taken off again. */
export type WorkEdit = (answer: WorkstreamsAnswer) => WorkstreamsAnswer;

/** Stands for a new group until the server has given it an ID. */
export const NEW_GROUP = 'new-group';
/** A second one that is made before the first has its ID has its name behind that. */
export const isNewGroup = (id: string) => id === NEW_GROUP || id.startsWith(`${NEW_GROUP}:`);

export const withRow = (id: string, change: Partial<FoundWorkstream>): WorkEdit => (answer) => ({
  ...answer, workstreams: answer.workstreams.map((row) => (row.id === id ? { ...row, ...change } : row)),
});

export const withGroup = (id: string, change: Partial<WorkGroup>): WorkEdit => (answer) => ({
  ...answer, groups: answer.groups.map((group) => (group.id === id ? { ...group, ...change } : group)),
});

export const intoNewGroup = (id: string, name: string): WorkEdit => (answer) => {
  const there = answer.groups.find((group) => !group.hidden && group.name === name)?.id;
  const own = there ?? (answer.groups.some((group) => group.id === NEW_GROUP) ? `${NEW_GROUP}:${name}` : NEW_GROUP);
  const group: WorkGroup = { id: own, name, hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 }, askCards: [], nextNeeded: null, thenNeeded: [] };
  return withRow(id, { groupId: own })(there ? answer : { ...answer, groups: [...answer.groups, group] });
};

const rank = (standing: WorkstreamStanding) => WORKSTREAM_STANDINGS.indexOf(standing);
const later = (a: string | null, b: string | null) => (a === null || (b !== null && b > a) ? b : a);

const sumOf = <T extends object>(a: T, b: T) => Object.fromEntries(Object.entries(a).map(([part, n]) => [part, n + (b as Record<string, number>)[part]])) as T;

/** How far both are together. One without a tracker has nothing to add. Where a tracker was read in part, nobody can say it for the two of them. */
function farOf(one: FoundWorkstream, other: FoundWorkstream): FoundWorkstream['progress'] {
  if (one.progress && other.progress) return sumOf(one.progress, other.progress);
  const [known, rest] = one.progress ? [one.progress, other] : [other.progress, one];
  return rest.counts.tasks > 0 || rest.places.some(({ kind }) => kind === 'linear' || kind === 'plane') ? null : known;
}

/** One workstream with everything of the other. The more pressing of the two says where it stands. */
function joined(row: FoundWorkstream, gone: FoundWorkstream): FoundWorkstream {
  const { standing, status, next } = rank(gone.standing) < rank(row.standing) ? gone : row;
  const [nextNeeded = null, ...thenNeeded] = [row, gone].flatMap((one) => [one.nextNeeded, ...one.thenNeeded ?? []]).flatMap((need) => need ?? []).sort((a, b) => compareWhenPoints(a, b));
  return {
    ...row, standing, status, next,
    apart: rank(gone.apart) < rank(row.apart) ? gone.apart : row.apart,
    nextNeeded, thenNeeded,
    pinned: row.pinned || gone.pinned,
    waitsOn: standing === 'waiting' ? [...new Set([...row.waitsOn, ...gone.waitsOn])] : [],
    asks: row.asks + gone.asks,
    askCards: [...row.askCards, ...gone.askCards],
    finished: [...row.finished, ...gone.finished].sort((a, b) => b.at.localeCompare(a.at)),
    counts: {
      threads: row.counts.threads + gone.counts.threads,
      tasks: row.counts.tasks + gone.counts.tasks,
      pullRequests: row.counts.pullRequests + gone.counts.pullRequests,
    },
    progress: farOf(row, gone),
    ...(gone.hasLanded ? { hasLanded: true } : {}),
    stages: sumOf(row.stages, gone.stages),
    places: [...row.places, ...gone.places.filter(({ id }) => !row.places.some((one) => one.id === id))],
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

/** A place that several workstreams share then belongs to this one alone. A part of a project stays a part of it. */
export const placedIn = (place: WorkPlace, into: string): WorkEdit => (answer) => {
  if (!answer.workstreams.some(({ id }) => id === into)) return answer;
  const alone = { ...place, shared: place.part !== null && place.shared };
  return {
    ...answer,
    workstreams: answer.workstreams.map((row) => {
      const has = row.places.some(({ id }) => id === place.id);
      if (row.id !== into) return has ? { ...row, places: row.places.filter(({ id }) => id !== place.id) } : row;
      return { ...row, places: has ? row.places.map((one) => (one.id === place.id ? alone : one)) : [...row.places, alone] };
    }),
  };
};

/** Without these finished pieces. A workstream that was done with nothing else stands as `then` says, until the server knows. */
const withoutPieces = (gone: (id: string) => boolean, then: Partial<FoundWorkstream> & { standing: FoundWorkstream['apart'] }): WorkEdit => (answer) => {
  if (!answer.workstreams.some(({ finished }) => finished.some(({ id }) => gone(id)))) return answer;
  return {
    ...answer,
    workstreams: answer.workstreams.map((row) => {
      const finished = row.finished.filter(({ id }) => !gone(id));
      if (finished.length === row.finished.length) return row;
      if (finished.length > 0 || row.apart !== 'done') return { ...row, finished };
      return { ...row, finished, apart: then.standing, ...(row.standing === 'done' && then) };
    }),
  };
};

export const lookedAt = (id: string): WorkEdit => withoutPieces((one) => one === id, { standing: 'quiet' });

/** The agent has what the person wrote about these pieces, so it is its turn. */
export const answered = (ids: ReadonlySet<string>): WorkEdit =>
  withoutPieces((id) => ids.has(id), { standing: 'moving', status: AGENT_HAS_IT, next: null });

// ---- What goes to the server, and what the page says about it ----

export interface WorkChange {
  send: () => Promise<WorkstreamsChanged>;
  /** What the list looks like meanwhile. Left out where only the server knows. */
  edit?: WorkEdit;
  /** Drawn together with `edit`, such as going on to the next one. */
  also?: () => void;
  /** The note once it is done. */
  said?: { title: string; description?: string };
  /** The title of the note when it was refused. Null where the page says so in another place. */
  refused: string | null;
  /** Drawn together with the server's list. */
  arrived?: (changed: WorkstreamsChanged) => void;
  /** The person takes it back, and the server has yet to answer that. */
  undoing?: () => void;
  /** Goes back to where the person was, once it was refused or taken back. */
  undone?: () => void;
  /** Takes it back once a newer change has ended the server's own way to do that. */
  instead?: () => Promise<WorkstreamsChanged>;
  /** Its note has gone, and Undo with it. */
  over?: () => void;
}

/** Null when the name is the same. An empty one brings the name back that was found, and a group has no other. */
export function renameWork(own: FoundWorkstream | WorkGroup, name: string): WorkChange | null {
  const work = 'namedBy' in own;
  if (name === own.name || (!name && !(work && own.namedBy === 'person'))) return null;
  return {
    send: () => (work ? changeWorkstream(own.id, { name: name || null }) : changeWorkGroup(own.id, { name })),
    edit: !name ? undefined : work ? withRow(own.id, { name, namedBy: 'person' }) : withGroup(own.id, { name }),
    said: { title: name ? `Renamed “${own.name}” to “${name}”` : `“${own.name}” has the name again that ${BRAND.name} found` },
    refused: `“${own.name}” could not be renamed`,
  };
}

/** What the person says about it. The field where they wrote it says how that went. `was` is the text that they saw when they began. */
export const describeWork = (kind: 'work' | 'group', id: string, context: string | null, was: string | null): WorkChange => ({
  send: () => (kind === 'work' ? changeWorkstream : changeWorkGroup)(id, { context, contextWas: was }),
  edit: (kind === 'work' ? withRow : withGroup)(id, { context }),
  refused: null,
});

export const pinWork = ({ id, name, pinned }: FoundWorkstream, groupName: string): WorkChange => ({
  send: () => changeWorkstream(id, { pinned: !pinned }),
  edit: withRow(id, { pinned: !pinned }),
  said: { title: pinned ? `“${name}” is back in ${groupName}` : `“${name}” is pinned to the top` },
  refused: pinned ? `The pin of “${name}” could not be taken off` : `“${name}” could not be pinned`,
});

export const moveWorkToNewGroup = ({ id, name }: FoundWorkstream, newGroup: string): WorkChange => ({
  send: () => changeWorkstream(id, { newGroup }),
  edit: intoNewGroup(id, newGroup),
  said: { title: `“${name}” moved to the new group ${newGroup}` },
  refused: `“${name}” could not be moved`,
});

/** A group that was made a moment ago has no ID yet, only its name. */
export const moveWork = (own: FoundWorkstream, to: Pick<WorkGroup, 'id' | 'name'>): WorkChange => (isNewGroup(to.id) ? moveWorkToNewGroup(own, to.name) : {
  send: () => changeWorkstream(own.id, { groupId: to.id }),
  edit: withRow(own.id, { groupId: to.id }),
  said: { title: `“${own.name}” moved to ${to.name}` },
  refused: `“${own.name}” could not be moved`,
});

/** What the panel calls a place: the name, or the part of a project that belongs here. */
export const placeName = ({ name, part }: WorkPlace) => (part?.text ? `“${part.text}” in ${name}` : name);

export const movePlaceInto = (place: WorkPlace, into: Pick<FoundWorkstream, 'id' | 'name'>): WorkChange => ({
  send: () => movePlace(place.id, { workstreamId: into.id }),
  edit: placedIn(place, into.id),
  said: { title: `${placeName(place)} belongs to “${into.name}” now` },
  refused: `${placeName(place)} could not be moved`,
});

/** What a person might call the work in a place: "Shop web" for "northwind/shop-web". They can type another name at once. */
export const nameOfPlace = ({ kind, name, part }: WorkPlace): string =>
  // Only a repository has its owner before the stroke. A project can be called "Web/Android app".
  capital((part?.text ?? (kind === 'repository' ? name.split('/').at(-1)! : name)).replace(/[-_.\s]+/g, ' ').trim() || name).slice(0, WORK_NAME_MAX);

/** No two in a group have the same name, so that one gets a number. */
function freeName(name: string, others: readonly Pick<FoundWorkstream, 'name'>[]): string {
  const taken = new Set(others.map((one) => one.name.trim().toLowerCase()));
  let free = name;
  for (let count = 2; taken.has(free.toLowerCase()); count++) free = `${name.slice(0, WORK_NAME_MAX - `${count}`.length - 1)} ${count}`;
  return free;
}

/** `others` are those of the group that it goes to. The ID of the new one comes with the server's answer, so nothing shows before it. */
export const placeAlone = (
  place: WorkPlace, { id, name }: Pick<WorkGroup, 'id' | 'name'>, others: readonly Pick<FoundWorkstream, 'name'>[], onMade: (id: string) => void,
): WorkChange => {
  const newName = freeName(nameOfPlace(place), others);
  return {
    send: () => movePlace(place.id, isNewGroup(id) ? { newName, newGroup: name } : { newName, groupId: id }),
    said: { title: `“${newName}” is a workstream of its own now` },
    refused: `${placeName(place)} could not become a workstream of its own`,
    arrived: ({ made }) => {
      if (made) onMade(made);
    },
  };
};

const partOf = (own: string, into: string) => ({ title: `“${own}” is part of “${into}” now` });

export const mergeWork = ({ id, name }: FoundWorkstream, into: FoundWorkstream): WorkChange => ({
  send: () => mergeWorkstream(id, into.id),
  edit: merged(id, into.id),
  said: partOf(name, into.name),
  refused: `“${name}” could not be merged`,
  instead: () => restoreWorkstream(id),
});

/** `into` is the one that a duplicate belongs to. */
export const dismissWork = ({ id, name }: FoundWorkstream, how: WorkstreamDismiss, into: FoundWorkstream | undefined, at: string): WorkChange => ({
  send: () => dismissWorkstream(id, how),
  edit: dismissed(id, how, at),
  said: into ? partOf(name, into.name) : { title: `“${name}” is ${how.why === 'wrong' ? 'taken apart' : 'dismissed'}`, description: GOES_ON },
  refused: `“${name}” could not be dismissed`,
  instead: () => restoreWorkstream(id),
});

/** What an agent finished needs nothing more. */
export const looksGood = ({ id, what }: FinishedWork): WorkChange => ({
  send: () => seenFinished(id),
  edit: lookedAt(id),
  said: { title: 'Looks good', description: `${quoted(what)} is off the list. Nothing was sent.` },
  refused: 'This is still on the list',
});

/** `hiddenIn` is the name of its group, when the page does not show that one. */
export const restoreWork = ({ id, name }: DismissedWorkstream, hiddenIn?: string): WorkChange => ({
  send: () => restoreWorkstream(id),
  edit: restored(id),
  said: { title: `“${name}” is back`, description: hiddenIn && `Its group ${hiddenIn} is hidden.` },
  refused: `“${name}” could not be brought back`,
});

export const hideGroup = ({ id, name }: WorkGroup, hidden: boolean): WorkChange => ({
  send: () => changeWorkGroup(id, { hidden }),
  edit: withGroup(id, { hidden }),
  // The other screens leave a hidden group out as well
  said: hidden
    ? { title: `${name} is hidden`, description: 'So are its cards and conversations. The work in it goes on.' }
    : { title: `${name} shows again` },
  refused: `${name} could not be ${hidden ? 'hidden' : 'shown'}`,
});
