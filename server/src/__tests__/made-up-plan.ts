import { gather, type WorkFacts } from '../workstreams/found/facts.js';
import { sortByPlan, type PlanAsked } from '../workstreams/found/plan.js';
import { sortByRules, type Sorted, type SortedWorkstream } from '../workstreams/found/rules.js';
import { shareOut } from '../workstreams/found/shares.js';

/** A plan for the tests. It says of the person's work whatever a test has it say. */

type Named = Record<string, string>;
interface SentRow {
  id: string;
  name?: string;
  group: string;
  last?: true;
  settled?: true;
  threads?: Named | string[];
  repositories?: Named | string[];
  projects?: Named | string[];
  folders?: Named | string[];
  workedIn?: string[];
  open: { tasks: number; pulls: number; agents: number };
  tasks?: string[];
  pulls?: string[];
  agents?: string[];
}
export interface Sent {
  groups: { id: string; name: string; fixed?: true; apart?: true; loose?: Named }[];
  list: SentRow[];
}
/** The data of a question, without the words before it. */
export const dataOf = (question: string): Sent => JSON.parse(question.slice(question.lastIndexOf('\n') + 1));

/** Finds the IDs in a question by what they stand for. */
export class Ids {
  constructor(readonly sent: Sent) {}
  private readonly must = (id: string | undefined, name: string) => { if (!id) throw new Error(`Nothing in the question is called "${name}".`); return id; };
  private find = (all: Named | string[] = {}, name: string) => Object.entries(all).find(([id, one]) => one === name && /^[TP]/.test(id))?.[0];
  group = (name: string) => this.must(this.sent.groups.find((one) => one.name === name)?.id, name);
  row = (name: string) => this.must(this.sent.list.find((one) => one.name === name)?.id, name);
  rows = (...names: string[]) => names.map(this.row);
  thread = (title: string) => this.must([...this.sent.groups.map(({ loose }) => loose), ...this.sent.list.map(({ threads }) => threads)].map((all) => this.find(all, title)).find(Boolean), title);
  place = (name: string) => this.must(this.sent.list.flatMap((one) => [one.repositories, one.projects, one.folders]).map((all) => this.find(all, name)).find(Boolean), name);
  /** The whole list as it was sent, as an answer. */
  same = () => ({ groups: [] as { id: string; name: string }[], workstreams: this.sent.list.map(({ id, name = '', group }) => ({ name, group, has: [id] })) });
}

/** The list as somebody would write it down: the groups, and the names in them. */
export const written = ({ groups, workstreams }: Sorted) => Object.fromEntries(groups.map(({ key, name }) =>
  [name, workstreams.filter(({ group }) => group === key).map((one) => one.name).sort()] as const).filter(([, names]) => names.length));

/** Asks a plan that answers with what `say` makes of the question, and tells what became of the list. */
export async function askPlan(given: WorkFacts, say: (ids: Ids) => unknown, more: Partial<PlanAsked> = {}) {
  const work = gather(given);
  const rules = sortByRules(given, work);
  let question = '';
  const result = await sortByPlan(given, work, rules, {
    last: null, settled: () => undefined, hidden: new Set(),
    ask: async (text, _schema, validator) => {
      question = text;
      const read = validator.safeParse(say(new Ids(dataOf(text))));
      return read.success ? { ok: true, data: read.data, plan: 'Fable' } : { ok: false, reason: 'no_answer', note: 'The answer of the plan could not be read.' };
    },
    ...more,
  });
  const { sorted } = result;
  const { of } = shareOut(work, sorted.workstreams, sorted.homes);
  /** What is in one workstream. */
  const inside = (name: string) => {
    const row = sorted.workstreams.find((one) => one.name === name);
    if (!row) throw new Error(`No workstream is called "${name}", only ${sorted.workstreams.map((one) => one.name).join(', ')}.`);
    const { tasks, pulls } = of.get(row)!;
    return {
      namedBy: row.namedBy, others: row.others,
      threads: row.threads.map((ref) => work.threads.get(ref)!).filter(({ own }) => own).map(({ title }) => title).sort(), agents: row.threads.filter((ref) => !work.threads.get(ref)!.own).length,
      places: [...new Set(row.places.map(({ id }) => work.places.get(id)!.name))].sort(), tasks: tasks.filter(({ open }) => open).map(({ issue }) => issue.issueKey).sort(), pulls: pulls.map(({ shown }) => shown.number).sort(),
    };
  };
  return { result, sorted, rules, work, question, list: written(sorted), inside };
}

/** Everything of the person's that a list holds. An answer can put it elsewhere, and never lose any of it. */
export function held(work: ReturnType<typeof gather>, { groups, workstreams, homes }: Sorted) {
  const { of } = shareOut(work, workstreams, homes);
  const all = (pick: (row: SortedWorkstream) => readonly string[]) => [...new Set(workstreams.flatMap(pick))].sort();
  return {
    threads: [...new Set([...workstreams, ...groups].flatMap(({ threads }) => threads))].sort(), places: all(({ places }) => places.map(({ id }) => id)),
    tasks: all((row) => of.get(row)!.tasks.filter(({ open }) => open).map(({ id }) => id)), pulls: all((row) => of.get(row)!.pulls.map(({ id }) => id)), homes: [...homes.keys()].sort(),
  };
}
