import type { FoundWorkstream, WorkGroup, WorkPlace } from './contracts/found-workstreams.js';

/** What the examples are made from. Only what the person sees: nothing of a hidden group. */
export interface ExampleList {
  /** The open cards that an agent or a person waits on, the most urgent one first, by the line they are known by. */
  cards: readonly string[];
  workstreams: readonly Pick<FoundWorkstream, 'id' | 'groupId' | 'name' | 'standing' | 'pinned' | 'places'>[];
  groups: readonly Pick<WorkGroup, 'id' | 'name'>[];
}

/** Longer names make an example hard to read. */
const SHORT = 44;
const isShort = (name: string) => name.length <= SHORT && !/[\n`*[\]]/.test(name);

/** As a person calls it: a repository without its owner. */
const spoken = ({ kind, name }: WorkPlace) => (kind === 'repository' ? name.split('/').at(-1)! : name);

/** One of the two or more places of a workstream goes to its neighbour. */
function move({ workstreams }: ExampleList): string | null {
  for (const from of workstreams) {
    const place = from.places.filter(({ part, shared }) => !part && !shared).slice(1).find((one) => isShort(spoken(one)));
    const to = place && workstreams.find(({ id, groupId, name }) => id !== from.id && groupId === from.groupId && isShort(name));
    if (to) return `Move ${spoken(place)} to ${to.name}`;
  }
  const one = workstreams.find(({ pinned, name }) => !pinned && isShort(name));
  return one ? `Pin ${one.name} to the top` : null;
}

function putOff({ cards }: ExampleList): string | null {
  // The most urgent one is no good example of something that can wait
  const card = [...cards.slice(1), ...cards.slice(0, 1)].find(isShort);
  return card ? `Put “${card}” off until tomorrow` : null;
}

function question({ workstreams, groups }: ExampleList): string {
  const waiting = groups
    .map(({ id, name }) => ({ name, count: workstreams.filter(({ groupId, standing }) => groupId === id && standing === 'needs_you').length }))
    .filter(({ name, count }) => count > 0 && isShort(name))
    .sort((a, b) => b.count - a.count);
  return waiting.length > 1 ? `What waits for me at ${waiting[0].name}?` : 'What should I do first?';
}

/**
 * Up to three things to say to the maintenance agent, made from the person's own list: one about their workstreams, one
 * about a card and one question. The same list gives the same ones.
 */
export function maintenanceExamples(list: ExampleList): string[] {
  return [move(list), putOff(list), question(list)].filter((one) => one !== null);
}
