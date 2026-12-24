import { gather, type WorkFacts } from '../workstreams/found/facts.js';
import { sortByPlan, type PlanAsked, type Theirs } from '../workstreams/found/plan.js';
import { sortByRules, type Sorted, type SortedWorkstream } from '../workstreams/found/rules.js';
import { shareOut } from '../workstreams/found/shares.js';
import { facts, machine, project, pull, reviews, row, thread, workspace } from './made-up-work.js';

/** A plan for the tests. It says of the person's work whatever a test has it say. */

type Named = Record<string, string>;
interface SentRow {
  id: string;
  name?: string;
  group: string;
  context?: string;
  last?: true;
  settled?: true;
  threads?: Named | string[];
  repositories?: Named | string[];
  projects?: Named | string[];
  folders?: Named | string[];
  workedIn?: string[];
  tied?: string[];
  both?: true;
  open: { tasks: number; pulls: number; agents: number };
  tasks?: string[];
  pulls?: string[];
  agents?: string[];
}
export interface Sent {
  groups: { id: string; name: string; fixed?: true; apart?: true; context?: string; loose?: Named }[];
  list: SentRow[];
  dismissed?: { over?: string[]; wrong?: { name: string; had: string[] }[] };
}
/** The data of a question, without the words before it. */
export const dataOf = (question: string): Sent => JSON.parse(question.slice(question.lastIndexOf('\n') + 1));

/** Finds the IDs in a question by what they stand for. */
export class Ids {
  constructor(readonly sent: Sent) {}
  private readonly must = (id: string | undefined, name: string) => { if (!id) throw new Error(`Nothing in the question is called "${name}".`); return id; };
  private find = (all: Named | string[] = {}, name: string) => Object.entries(all).find(([id, one]) => one === name && /^[TP]/.test(id))?.[0];
  /** Without the account before a repository, and without what stands behind a project. */
  private bare = (all: Named | string[] = {}, isRepository = false) => Object.fromEntries(Object.entries(all).map(([id, one]) => [id, isRepository ? one.split('/').at(-1)! : one.replace(/ \([^()]*\)$/, '')]));
  group = (name: string) => this.must(this.sent.groups.find((one) => one.name === name)?.id, name);
  row = (name: string) => this.must(this.sent.list.find((one) => one.name === name)?.id, name);
  rows = (...names: string[]) => names.map(this.row);
  thread = (title: string) => this.must([...this.sent.groups.map(({ loose }) => loose), ...this.sent.list.map(({ threads }) => threads)].map((all) => this.find(all, title)).find(Boolean), title);
  /** By its whole name in the question, or by its own name alone. */
  place = (name: string) => {
    const all = this.sent.list.flatMap(({ repositories, projects, folders }) => [repositories, projects, folders, this.bare(repositories, true), this.bare(projects)]);
    return this.must(all.map((one) => this.find(one, name)).find(Boolean), name);
  };
  /** The whole list as it was sent, as an answer. */
  same = () => ({ groups: [] as { id: string; name: string }[], workstreams: this.sent.list.map(({ id, name = '', group }) => ({ name, group, has: [id] })) });
}

/** The list as somebody would write it down: the groups, and the names in them. */
const written = ({ groups, workstreams }: Sorted) => Object.fromEntries(groups.map(({ key, name }) =>
  [name, workstreams.filter(({ group }) => group === key).map((one) => one.name).sort()] as const).filter(([, names]) => names.length));

/** Asks a plan that answers with what `say` makes of the question, and tells what became of the list. The person can have changed rows, and written about them. */
export async function askPlan(given: WorkFacts, say: (ids: Ids) => unknown, { settled = () => undefined, context, groupContext, isNews, dismissed, ...more }: Partial<PlanAsked & Omit<Theirs, 'sorted' | 'was'>> = {}) {
  const work = gather(given);
  const rules = sortByRules(given, work);
  let question = '';
  const result = await sortByPlan(given, work, rules, {
    last: null, hidden: new Set(), saying: (sorted) => ({ sorted, settled, context, groupContext, isNews, dismissed, was: (one) => one }),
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

/** Works for two clients and for themself. Nobody wrote a settings file. */
export const busy = (more: Partial<WorkFacts> = {}) => facts({
  machines: [machine('Studio', [
    project('pa', 'patient-app', 'northwind/patient-app'), project('px', 'px-mobile', 'northwind/px-mobile'), project('pf', 'platform', 'northwind/platform'),
    project('sw', 'shop-web', 'contoso/shop-web'), project('home', 'Personal'),
  ], [
    thread('pa', 'Northwind: Patient app', { id: 'patient', made: 40 }), ...['a', 'b', 'c'].map((letter) => thread('pa', `Booking test ${letter}`, { by: 'agent', from: 'Studio:patient' })),
    thread('px', 'Push notices', { by: 'agent', pulls: [['northwind/px-mobile', 3, 'Push notices']] }),
    thread('pf', 'Northwind: Billing', { id: 'billing', made: 20 }), thread('pf', 'Northwind: Reports', { id: 'reports', made: 9 }), thread('pf', 'Northwind: Exports', { id: 'exports', made: 8 }),
    thread('pf', 'Weekly file', { by: 'agent', from: 'Studio:exports' }),
    thread('sw', 'Contoso / Shop', { id: 'shop', made: 25 }), thread('sw', 'Contoso / Newsletter', { id: 'news', made: 12 }),
    thread('home', 'Taxes 2026', { id: 'taxes', made: 12 }), thread('home', 'Lisbon trip', { id: 'lisbon', made: 6 }), thread('home', 'Why is my printer offline?', { id: 'printer', made: 2 }),
  ])],
  board: [
    row('linear:linearProjects', 'Platform', 'Northwind', [
      ['NW-31', 'Billing: retry failed invoices', { by: 'Dana Reyes' }], ['NW-35', 'Reports: weekly PDF'], ['NW-36', 'Exports: file for the accountant'], ['NW-37', 'Move the servers'],
    ]),
    reviews([pull('contoso/shop-web', 7, 'Correct the footer', true)]),
  ],
  ...more,
});
export const BY_RULES = { Personal: ['Lisbon trip', 'Taxes 2026'], Northwind: ['Billing', 'Exports', 'Patient app', 'Px mobile', 'Reports'], Contoso: ['Newsletter', 'Shop'] };

type Say = { name?: unknown; group?: unknown; has?: unknown };
/** An answer that takes these entries, and leaves every other row as it was sent, unless it is one that the plan forgot. */
export const but = (ids: Ids, workstreams: Say[], groups: unknown[] = [], forgot: string[] = []) => {
  const named = new Set([...workstreams.flatMap(({ has }) => (Array.isArray(has) ? has : [])), ...ids.rows(...forgot)]);
  return { groups, workstreams: [...workstreams, ...ids.same().workstreams.filter(({ has: [id] }) => !named.has(id))] };
};

/** Has a settings file with a client that is kept apart, a client, and what they make themself. */
export const studio = (more: Partial<WorkFacts> = {}) => facts({
  ownWorkspaces: true,
  workspaces: [
    workspace('clinic', 'Clinic', { threadTitlePatterns: ['clinic'], trackerSources: ['linear'], linearTeams: ['Clinic'], githubOrgs: ['clinic-labs'], isolated: true }),
    workspace('clients', 'Studio: Clients', { githubRepos: ['studio/harbour-site'] }),
    workspace('products', 'Studio: Products', { trackerSources: ['plane'], githubOrgs: ['studio'], fallback: true }),
  ],
  machines: [machine('Studio', [
    project('api', 'clinic-api', 'clinic-labs/clinic-api'), project('dental', 'dental', 'studio/dental'), project('tally', 'tally', 'studio/tally'), project('harbour', 'harbour-site', 'studio/harbour-site'),
    project('ledger', 'pocket-ledger', 'danareyes/pocket-ledger'), project('home', 'Personal'),
  ], [
    thread('api', 'Clinic: Patient records', { id: 'records', made: 30 }), thread('api', 'Clinic: Billing', { id: 'billing', made: 20 }),
    thread('dental', 'Village dentist', { id: 'dentist', made: 20 }), thread('tally', 'Tally', { id: 'tally', made: 30 }), thread('harbour', 'Harbour site', { id: 'harbour', made: 14 }),
    thread('ledger', 'Pocket ledger', { id: 'ledger', made: 18 }), thread('home', 'Taxes 2026', { id: 'taxes', made: 12 }), thread('home', 'Lisbon trip', { id: 'lisbon', made: 6 }),
  ])],
  board: [row('linear:linearTeams', 'Clinic', null, [['CL-1', 'Patient records: import'], ['CL-2', 'Billing: VAT']], 'clinic')],
  ...more,
});
export const FILED = { Clinic: ['Billing', 'Patient records'], 'Studio: Clients': ['Harbour site'], 'Studio: Products': ['Tally', 'Village dentist'], Personal: ['Lisbon trip', 'Pocket ledger', 'Taxes 2026'] };

/** Numbers that look random and are the same in each run. */
export const dice = (seed: number) => () => { seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32; return seed / 2 ** 32; };
