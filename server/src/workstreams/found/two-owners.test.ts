import { describe, expect, it } from 'vitest';
import { askPlan, but, dataOf, held, type Ids } from '../../__tests__/made-up-plan.js';
import { clients, facts, machine, project, row, thread } from '../../__tests__/made-up-work.js';
import { gather, type WorkFacts } from './facts.js';
import { layOver, type LastList } from './last.js';
import { asking, type Asked } from './question.js';
import { sortByRules } from './rules.js';
import { atOnce } from './slices.js';

const ALIKE = ['agents', 'website', 'api', 'security'];
/** A plan that does not answer. */
const silent = async () => ({ ok: false, reason: 'no_room', note: 'Studio Max is out of room, so it did not sort your work.' } as const);
/** Whether a settings file says whose is whose. */
const LIVES = [['no settings file', false], ['a settings file', true]] as const;

type Got = Pick<Awaited<ReturnType<typeof askPlan>>, 'sorted' | 'work'>;
/** What stands in each row, by the titles of the person's threads and the names of the places. */
const rowsOf = ({ sorted, work }: Got) => sorted.workstreams.map(({ name, threads, places }) => ({
  name, has: [...new Set([
    ...threads.flatMap((ref) => { const one = work.threads.get(ref)!; return one.own ? one.title : []; }), ...places.map(({ id }) => { const { kind, name: its, scope } = work.places.get(id)!; return scope ? `${kind}: ${its}` : its; }),
  ])].sort(),
}));
const withThis = (got: Got, thing: string) => rowsOf(got).filter(({ has }) => has.includes(thing)).map(({ has }) => has);
/** The rows that hold something of two of these three: one client, the other one, and what the person makes themself. */
const mixed = (got: Got) => rowsOf(got).filter(({ has }) => [/^fabrikam|^plane: /i, /^boiler|^linear: boiler/i, /^launch|^linear: (?:rocket|website)/i].filter((side) => has.some((one) => side.test(one))).length > 1);

/** With an agent's thread in the one client's `agents` that has a pull request in the other one's `api`. */
const tying = ({ machines: [one], ...rest }: WorkFacts): WorkFacts => (
  { ...rest, machines: [{ ...one, threads: [...one.threads, thread('b-agents', 'Ask the API for the keys', { by: 'agent', moved: 1, pulls: [['fabrikam-labs/api', 9, 'Ask for the keys']] })] }] });

describe('the question about two clients who call their things alike', () => {
  const ask = (given: WorkFacts, more: Partial<Asked> = {}) => {
    const work = gather(given);
    const { text } = atOnce(asking(given, work, { sorted: sortByRules(given, work), settled: () => undefined, hidden: new Set(), ...more }));
    return { data: text.slice(text.lastIndexOf('\n')), sent: dataOf(text) };
  };
  const named = ({ sent }: ReturnType<typeof ask>, kind: 'projects' | 'repositories') => sent.list.flatMap((one) => [...Object.values(one[kind] ?? {}), ...one.workedIn ?? []]).sort();

  it.each(LIVES)('says whose each repository and each project is, with %s', (_, own) => {
    const asked = ask(clients({ own }));
    expect(named(asked, 'repositories')).toEqual(expect.arrayContaining([...ALIKE.map((name) => `boiler-shop/${name}`), 'fabrikam-labs/api', 'fabrikam-labs/app', 'rocket']));
    expect(named(asked, 'projects')).toEqual(expect.arrayContaining(['API (Plane, fabrikam-labs)', 'Agents (Plane, fabrikam-labs)', 'Security (Plane, fabrikam-labs)', 'Website (Plane, fabrikam-labs)']));
    expect(asked.data).not.toMatch(/danareyes/i);
  });

  it('says the team of a project that no repository speaks for', () => {
    const { projects } = ask(facts({ board: [row('linear:linearProjects', 'Rota', 'Kitchen', [['KI-1', 'Swap two shifts']]), row('plane:planeProjects', 'Menu', null, [['MEN-1', 'Print it']])] })).sent.list.reduce((all, one) => ({ projects: { ...all.projects, ...one.projects } }), { projects: {} });
    expect(Object.values(projects)).toEqual(['Rota (Linear, Kitchen)', 'Menu (Plane)']);
  });

  it('has no account that can be the name the person signs in with', () => {
    const given = clients();
    const { data, sent } = ask({ ...given, me: { names: [], logins: [], isUnsure: true } });
    expect(data).not.toMatch(/danareyes|fabrikam-labs|boiler-shop/i);
    const owners = sent.list.flatMap(({ repositories = {} }) => Object.values(repositories)).map((name) => name.split('/')[0]);
    expect(new Set(owners).size).toBe(3);
    expect(owners.every((name) => /^account \d$/.test(name))).toBe(true);
  });

  it('names no owner whose group the person hid', () => {
    // One of the threads that they see works in a repository of the hidden client.
    const given = facts({
      machines: [machine('Studio', [project('s', 'shop-web', 'contoso/shop-web'), project('p', 'platform', 'northwind/platform')], [
        ...['Shop', 'Newsletter'].map((name) => thread('s', `Contoso: ${name}`, { made: 20 })), ...['Billing', 'Reports'].map((name) => thread('p', `Northwind: ${name}`, { made: 20 })), thread('s', 'Northwind: Price list', { made: 20 }),
      ])],
    });
    expect(ask(given).data).toMatch(/contoso\/shop-web/);
    expect(ask(given, { hidden: new Set(['found:contoso']) }).data).not.toMatch(/contoso/i);
  });

  it('names what works for two owners at once, by the IDs of both entries', () => {
    expect(ask(clients()).data).not.toContain('"tied"');
    const { list } = ask(tying(clients())).sent;
    const [api, boiler] = ['API', 'Boiler Shop'].map((name) => list.find((one) => one.name === name)!);
    expect([api.tied, boiler.tied]).toEqual([[boiler.id], [api.id]]);
  });
});

it('makes one of what two owners have where a thread works for both, and leaves it so', async () => {
  const life = tying(clients());
  const got = await askPlan(life, (ids) => but(ids, [{ name: 'Door locks', group: ids.group('Fabrikam labs'), has: [ids.row('API'), ids.place('boiler-shop/agents')] }]));
  expect(rowsOf(got).find(({ name }) => name === 'Door locks')?.has).toEqual(['boiler-shop/agents', 'fabrikam-labs/api', 'plane: API']);
  const again = await askPlan(life, () => null, { last: got.result.last, ask: silent });
  expect(rowsOf(again)).toEqual(rowsOf(got));
});

describe.each(LIVES)('an answer about two clients who call their things alike, with %s', (_, own) => {
  const life = clients({ own });
  const home = (ids: Ids) => ids.sent.list.find(({ name }) => name === 'Security')!.group;
  /** The rules have it right by now. */
  const right = askPlan(life, (ids) => ids.same());

  it('stands when it leaves both apart', async () => {
    const got = await right;
    expect(mixed(got)).toEqual([]);
    for (const name of ['Agents', 'Website', 'API', 'Security']) expect(withThis(got, `plane: ${name}`)).toHaveLength(1);
  });

  /** Each of these made one thing of what is two. */
  const wrong: [string, (ids: Ids) => { name: string; group: string; has: string[] }[]][] = [
    ['each pair of one name', (ids) => ['Agents', 'Website', 'API', 'Security'].map((name) => ({ name: `${name} work`, group: home(ids), has: [ids.place(`${name} (Plane, fabrikam-labs)`), ids.place(`boiler-shop/${name.toLowerCase()}`)] }))],
    ['the agents of both and the security of a third product', (ids) => [{ name: 'Security agents', group: home(ids), has: [ids.row('Agents'), ids.place('boiler-shop/agents'), ids.thread('Launch: Security')] }]],
    ['all of that in the security of one client', (ids) => [{ name: 'Security', group: home(ids), has: [ids.row('Security'), ids.row('Agents'), ids.place('boiler-shop/agents'), ids.place('boiler-shop/security'), ids.thread('Launch: Security')] }]],
    ['two websites and a thread', (ids) => [{ name: 'Rocket website', group: home(ids), has: [ids.place('Website (Linear)'), ids.place('Website (Plane, fabrikam-labs)'), ids.thread('Launch: Rocket')] }]],
    ['everything that has to do with an API or the web', (ids) => [{ name: 'Web', group: home(ids), has: [ids.row('API'), ids.row('Website'), ids.place('boiler-shop/api'), ids.place('boiler-shop/website'), ids.place('boiler-shop/designs')] }]],
  ];
  it.each(wrong)('does not join %s', async (_what, say) => {
    const got = await askPlan(life, (ids) => but(ids, say(ids)));
    expect(mixed(got)).toEqual([]);
    expect(held(got.work, got.sorted)).toEqual(held((await right).work, (await right).sorted));
  });

  it('puts what most of an entry is together, under the name and in the group that it gave', async () => {
    const got = await askPlan(life, (ids) => but(ids, [{ name: 'Safety', group: home(ids), has: [...ids.rows('Security', 'Agents'), ids.place('boiler-shop/security')] }]));
    expect(rowsOf(got).find(({ name }) => name === 'Safety')?.has).toEqual(expect.arrayContaining(['Fabrikam: Security HQ', 'plane: Agents', 'plane: Security']));
    expect(mixed(got)).toEqual([]);
  });

  describe('that Dusk took before it asked whose a thing is', () => {
    /** The list of that answer: the agents of both clients and the security of a third product are one row in it. */
    const before = async (): Promise<LastList> => {
      const { work, result: { last } } = await right;
      const { byOwner: _since, ...old } = last!;
      const isIn = (id: string) => { const place = work.places.get(id); return work.threads.get(id)?.title === 'Launch: Security' || place?.name === 'boiler-shop/agents' || (place?.kind === 'plane' && place.name === 'Agents'); };
      const [threads, places] = [old.workstreams.flatMap((one) => one.threads.filter(isIn)), old.workstreams.flatMap((one) => one.places.filter(({ id }) => isIn(id)))];
      const left = old.workstreams.map((one) => ({ ...one, threads: one.threads.filter((ref) => !isIn(ref)), places: one.places.filter(({ id }) => !isIn(id)) })).filter((one) => one.threads.length || one.places.length);
      return { ...old, workstreams: [...left, { name: 'Security agents', namedBy: 'plan', others: [], group: left[0].group, threads, places }] };
    };
    const lay = (last: LastList) => {
      const work = gather(life);
      return { work, ...atOnce(layOver(life, work, { sorted: sortByRules(life, work), hidden: new Set() }, last)) };
    };

    it('comes apart before a plan is asked, and is new to the plan once', async () => {
      const last = await before();
      const laid = lay(last);
      expect(mixed(laid)).toEqual([]);
      expect(laid.sorted.workstreams.map(({ name }) => name)).not.toContain('Security agents');
      expect(rowsOf(laid).map(({ has }) => has).sort()).toEqual(rowsOf(await right).map(({ has }) => has).sort());
      expect(laid.fresh.size).toBeGreaterThan(0);
      // The next answer was looked at, so nothing is left to be asked about.
      const { result } = await askPlan(life, (ids) => ids.same(), { last });
      const then = lay(result.last!);
      expect([mixed(then), then.fresh.size]).toEqual([[], 0]);
    });

    it('does not come back when a plan joins it again', async () => {
      const joining = (ids: Ids) => but(ids, [{ name: 'Security agents', group: home(ids), has: [ids.place('Agents (Plane, fabrikam-labs)'), ids.place('boiler-shop/agents'), ids.thread('Launch: Security')] }]);
      const got = await askPlan(life, joining, { last: await before() });
      expect(mixed(got)).toEqual([]);
      const then = lay(got.result.last!);
      expect([mixed(then), then.fresh.size]).toEqual([[], 0]);
    });
  });
});
