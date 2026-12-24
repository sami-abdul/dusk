import { describe, expect, it } from 'vitest';
import { askPlan, but, dataOf, type Ids } from '../../__tests__/made-up-plan.js';
import { clients, facts, machine, project, pull, reviews, row, thread } from '../../__tests__/made-up-work.js';
import type { WorkFacts } from './facts.js';
import { layOver, type LastList } from './last.js';
import { asking, type Asked } from './question.js';
import { sortByRules } from './rules.js';
import { atOnce } from './slices.js';

const ALIKE = ['agents', 'website', 'api', 'security'];
const THEIRS = ['agents', 'api', 'core', 'designs', 'security', 'website'].map((name) => `boiler-shop/${name}`);
/** A plan that does not answer. */
const silent = async () => ({ ok: false, reason: 'no_room', note: 'Studio Max is out of room, so it did not sort your work.' } as const);
const lives = [['the rules', false], ['a settings file', true]] as const;

type Got = Awaited<ReturnType<typeof askPlan>>;
/** What stands in each row, by the names that the places and the person's threads have. */
const rowsOf = ({ sorted, work }: Pick<Got, 'sorted' | 'work'>) => sorted.workstreams.map(({ name, threads, places }) => ({
  name, has: [...new Set([...threads.flatMap((ref) => { const one = work.threads.get(ref)!; return one.own ? one.title : []; }), ...places.map(({ id }) => { const at = work.places.get(id)!; return at.scope ? `${at.kind}: ${at.name}` : at.name; })])].sort(),
}));
const rowWith = (got: Pick<Got, 'sorted' | 'work'>, thing: string) => rowsOf(got).filter(({ has }) => has.includes(thing));
/** Nothing of one client is in a row with something of the other, and nothing of a third product is with either. */
const expectApart = (got: Pick<Got, 'sorted' | 'work'>) => {
  const sides = [/^fabrikam|^plane: /i, /^boiler|^linear: boiler/i, /^launch/i];
  for (const { name, has } of rowsOf(got)) expect(`${name}: ${sides.filter((side) => has.some((one) => side.test(one))).length > 1 ? has.join(', ') : ''}`).toBe(`${name}: `);
};

describe('the question about two clients who call their things alike', () => {
  const ask = (given: WorkFacts, more: Partial<Asked> = {}) => askPlan(given, (ids) => ids.same(), more).then(({ question }) => dataOf(question));
  const named = (sent: ReturnType<typeof dataOf>, kind: 'projects' | 'repositories') => sent.list.flatMap((one) => Object.values(one[kind] ?? {})).sort();

  it.each(lives)('says whose each repository and each project is, with %s', async (_, own) => {
    const sent = await ask(clients({ own }));
    expect(named(sent, 'repositories')).toEqual(expect.arrayContaining([...ALIKE.map((name) => `boiler-shop/${name}`), 'fabrikam-labs/api', 'fabrikam-labs/app', 'rocket']));
    expect(named(sent, 'projects')).toEqual(expect.arrayContaining(['API (Plane, fabrikam-labs)', 'Agents (Plane, fabrikam-labs)', 'Security (Plane, fabrikam-labs)', 'Website (Plane, fabrikam-labs)', 'Website (Linear)']));
  });
});
