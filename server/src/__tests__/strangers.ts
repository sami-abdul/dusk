import type { Work } from '../workstreams/found/facts.js';
import type { Owners, Things } from '../workstreams/found/owners.js';

/**
 * The pairs in one row that are of two owners and that no fact ties, by their names. A fact is a thread that works in
 * both, a task that a repository names, or an agent that works for a thread. It can lead over other things of the row.
 */
export function strangers(owners: Owners, work: Work, row: Things): [string, string][] {
  const above = new Map<string, string>();
  const top = (id: string): string => (above.has(id) ? top(above.get(id)!) : id);
  const tie = (one: string, other: string) => { const [a, b] = [top(one), top(other)]; if (a !== b) above.set(a, b); };
  const here = new Map([...row.places].map((place) => [place.id, place]));
  const threads = [...row.threads].flatMap((ref) => work.threads.get(ref) ?? []);
  for (const { ref, leader, place, pulls, tasks } of threads) {
    if (leader) tie(ref, leader);
    for (const id of [place, ...[...pulls].map((one) => work.pulls.get(one)?.place), ...[...tasks].map((one) => work.tasks.get(one)?.place)]) if (here.has(id ?? '')) tie(ref, id!);
  }
  for (const id of here.keys()) for (const project of work.places.get(id)!.serves.keys()) if (here.has(project)) tie(id, project);
  const things = [
    ...threads.filter(({ own, settled }) => own && !settled).map(({ ref, title }) => ({ id: ref, name: title, its: { threads: [ref], places: [] } })),
    ...[...here.values()].map((place) => ({ id: place.id, name: `${place.id.split(':')[0]} ${work.places.get(place.id)!.name}`, its: { threads: [], places: [place] } })),
  ];
  const pairs = things.flatMap((one, i) => things.slice(i + 1).map((other) => [one, other] as const));
  for (const [one, other] of pairs) if (owners.areOne(one.its, other.its)) tie(one.id, other.id);
  return pairs.filter(([one, other]) => top(one.id) !== top(other.id) && owners.areOthers(one.its, other.its)).map(([one, other]) => [one.name, other.name]);
}
