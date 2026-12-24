import { describe, expect, it } from 'vitest';
import { askPlan, but, dataOf, held, type Ids } from '../../__tests__/made-up-plan.js';
import { clients, facts, machine, many, project, row, thread, workspace } from '../../__tests__/made-up-work.js';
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

/** With an agent's thread in the one client's `agents` that has a pull request in the other one's `api`, which can be merged by now. */
const tying = ({ machines: [one], ...rest }: WorkFacts, open = true): WorkFacts => {
  const agent = thread('b-agents', 'Ask the API for the keys', { id: 'keys', by: 'agent', moved: 1, pulls: [['fabrikam-labs/api', 9, 'Ask for the keys']] });
  return { ...rest, machines: [{ ...one, threads: [...one.threads, { ...agent, pulls: agent.pulls.map((pull) => ({ ...pull, open })) }] }] };
};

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
    expect(Object.values(projects)).toEqual(['Rota (Linear, in Kitchen)', 'Menu (Plane)']);
  });

  it('does not say that a project is in a team of the person when that has the name they sign in with', () => {
    const given = facts({ board: [row('linear:linearProjects', 'Rota', 'danareyes', [['KI-1', 'Swap two shifts']])] });
    expect(ask(given).sent.list.flatMap(({ projects = {} }) => Object.values(projects))).toEqual(['Rota (Linear)']);
  });

  it.each([['GitHub was never asked', true], ['nothing says who they are at GitHub', undefined]])('has no account that can be the name the person signs in with, while %s', (_what, isUnsure) => {
    const given = clients();
    const { data, sent } = ask({ ...given, me: { names: [], logins: [], isUnsure } });
    expect(data).not.toMatch(/danareyes\/|fabrikam-labs|boiler-shop/i);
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

  it('names no account of a hidden group that is called otherwise, also not behind a project that they see', () => {
    const given = facts({
      ownWorkspaces: true, workspaces: [workspace('contoso', 'Contoso', { githubOrgs: ['ctso-labs'] }), workspace('rest', 'Rest', { threadTitlePatterns: ['^rest'], trackerSources: ['linear'], fallback: true })],
      machines: [machine('Studio', [project('s', 'shop-web', 'ctso-labs/shop-web'), project('home', 'home', 'danareyes/home')], [
        thread('s', 'Newsletter', { made: 20 }), thread('home', 'Rest: Rota', { made: 20, issues: ['KI-4'] }), ...['a', 'b', 'c'].map((letter, i) => thread('s', `Step ${letter}`, { by: 'agent', pulls: [['ctso-labs/shop-web', i + 1, `KI-${i + 1} Swap`]] })),
      ])],
      board: [row('linear:linearProjects', 'Rota', null, many(4, (letter, i) => [`KI-${i + 1}`, `Swap shift ${letter}`]), 'rest')],
    });
    expect(ask(given).data).toMatch(/Rota \(Linear, ctso-labs\)/);
    expect(ask(given, { hidden: new Set(['contoso']) }).data).toMatch(/Rota \(Linear\)/);
    expect(ask(given, { hidden: new Set(['contoso']) }).data).not.toMatch(/ctso/i);
  });

  it('names what works for two owners at once, by the IDs of both entries', () => {
    expect(ask(clients()).data).not.toContain('"tied"');
    const { list } = ask(tying(clients())).sent;
    const [api, boiler] = ['API', 'Boiler Shop'].map((name) => list.find((one) => one.name === name)!);
    expect([api.tied, boiler.tied]).toEqual([[boiler.id], [api.id]]);
  });
});

describe('where a thread works for two owners', () => {
  const life = tying(clients());
  const LOCKS = ['boiler-shop/agents', 'fabrikam-labs/api', 'plane: API'];
  const joining = (more: (ids: Ids) => string[] = () => []) => askPlan(life, (ids) => but(ids, [{ name: 'Door locks', group: ids.group('Fabrikam labs'), has: [ids.row('API'), ids.place('boiler-shop/agents'), ...more(ids)] }]));
  const locks = (got: Got) => rowsOf(got).find(({ name }) => name === 'Door locks')?.has;

  it('an answer makes one of both, and that stays when the pull request is merged', async () => {
    const got = await joining();
    expect(locks(got)).toEqual(LOCKS);
    for (const open of [true, false]) {
      const again = await askPlan(tying(clients(), open), () => null, { last: got.result.last, ask: silent });
      expect(rowsOf(again)).toEqual(rowsOf(got));
      expect(again.result.last).toEqual(got.result.last);
    }
  });

  it('the next question says that this one came together so, and an answer that leaves it changes nothing', async () => {
    const { result: { last }, ...got } = await joining();
    const again = await askPlan(tying(clients(), false), (ids) => {
      expect(ids.sent.list.filter(({ both }) => both).map(({ name }) => name)).toEqual(['Door locks']);
      return ids.same();
    }, { last });
    expect(rowsOf(again)).toEqual(rowsOf(got));
  });

  it('the other work of both stays apart', async () => {
    const got = await joining((ids) => [ids.place('boiler-shop/website'), ids.place('boiler-shop/designs')]);
    expect(locks(got) ?? withThis(got, 'plane: API')[0]).not.toEqual(expect.arrayContaining(['boiler-shop/website']));
    for (const name of ['website', 'designs']) expect(withThis(got, `boiler-shop/${name}`)).toEqual([expect.arrayContaining(['Boiler Shop HQ'])]);
    const more = await joining((ids) => [ids.row('Security')]);
    expect(locks(more)).toEqual([...LOCKS.slice(0, 2), 'fabrikam-labs/platform', 'plane: API', 'plane: Security', 'Fabrikam: Security HQ'].sort());
  });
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

  describe('from before anybody asked whose a thing is', () => {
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

    it('is new to the plan until one has got it, also when its group is hidden the first time', async () => {
      const last = await before();
      const work = gather(life);
      const { sorted } = lay(last);
      const group = sorted.workstreams.find(({ places }) => places.some(({ id }) => work.places.get(id)!.name === 'Agents'))!.group;
      const { result } = await askPlan(life, (ids) => ids.same(), { last, hidden: new Set([group]) });
      const then = lay(result.last!);
      expect([...then.fresh].map((key) => work.places.get(key)?.name ?? work.threads.get(key)!.title)).toContain('Agents');
      const { result: later } = await askPlan(life, (ids) => ids.same(), { last: result.last });
      expect(lay(later.last!).fresh.size).toBe(0);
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
