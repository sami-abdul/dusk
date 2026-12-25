import { describe, expect, it } from 'vitest';
import { askPlan, but, dataOf, held, Ids } from '../../__tests__/made-up-plan.js';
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

/** Two clients with one repository each, and an agent of the one that has a pull request in the repository of the other. `offer` is one for the person's own. */
const prices = (repository = 'contoso/shop', offer: Parameters<typeof thread>[2] = {}) => facts({
  machines: [machine('Studio', [project('desk', 'desk', 'northwind/desk'), project('shop', 'shop', 'contoso/shop'), project('home', 'home', 'danareyes/home')], [
    thread('desk', 'Price list', { id: 'prices', made: 20 }), thread('desk', 'Show the prices', { by: 'agent', from: 'Studio:prices', pulls: [[repository, 5, 'Show the prices']] }), thread('shop', 'Newsletter', { made: 20 }),
    thread('home', 'Northwind: Offer', { made: 9 }), thread('home', 'Contoso: Offer 2027', { made: 9, ...offer }),
  ])],
});

/** An agent works for the API of one client and for the agents of another one. Since then the latter has a website too, with a project for both. */
const doors = (isLater = false) => facts({
  machines: [machine('Studio', [project('api', 'api', 'fabrikam-labs/api'), ...['agents', 'website'].map((name) => project(name, name, `boiler-shop/${name}`))], [
    thread('api', 'Fabrikam: Limits', { id: 'limits', made: 20 }), thread('agents', 'Ask the API for the keys', { id: 'keys', by: 'agent', moved: 1, pulls: [['fabrikam-labs/api', 9, 'Ask for the keys']] }),
    thread('agents', 'Fix the queue', { id: 'queue', by: 'agent', moved: 1, pulls: [['boiler-shop/agents', 3, isLater ? 'DR-1 Fix the queue' : 'Fix the queue']] }),
    ...(isLater ? [thread('website', 'Draw the header', { id: 'header', by: 'agent', moved: 1, pulls: [['boiler-shop/website', 4, 'DR-2 Draw the header']] })] : []),
  ])],
  board: [row('plane:planeProjects', 'API', null, [['API-1', 'Limit the calls']]), ...(isLater ? [row('linear:linearProjects', 'Boiler Shop', null, many(4, (letter, i) => [`DR-${i + 1}`, `Order boiler ${letter}`]))] : [])],
});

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

  it('names no account of a hidden group behind a project, also when a repository of it stands in no entry', () => {
    const given = (isMore = false) => facts({
      machines: [machine('Studio', [project('s', 'shop-web', 'ctso-labs/shop-web'), project('home', 'home', 'danareyes/home'), project('tools', 'tools', 'ctso-labs/tools')], [
        thread('s', 'Contoso: Newsletter', { made: 20 }), thread('s', 'Contoso: Shop', { made: 20 }), thread('home', 'Rota', { made: 20, issues: ['KI-4'] }),
        ...['a', 'b', 'c'].map((letter, i) => thread('s', `Step ${letter}`, { by: 'agent', pulls: [['ctso-labs/shop-web', i + 1, `KI-${i + 1} Swap`]] })), ...(isMore ? [thread('tools', 'Look at the logs', { by: 'agent', moved: 1 })] : []),
      ])],
      board: [row('linear:linearProjects', 'Rota', null, many(4, (letter, i) => [`KI-${i + 1}`, `Swap shift ${letter}`]))],
    });
    expect(ask(given()).data).toMatch(/Rota \(Linear, ctso-labs\)/);
    for (const isMore of [false, true]) expect(ask(given(isMore), { hidden: new Set(['found:contoso']) }).data).toMatch(/Rota \(Linear\)/);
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

  it('has the accounts of another host as numbers, since nobody knows which of them is the name the person signs in with there', () => {
    const elsewhere = (id: string, repository: string) => ({ ...project(id, id, repository), repository: { ...project(id, id, repository).repository!, key: `gitlab.com/${repository}` } });
    const given = facts({ machines: [machine('Studio', [project('shop', 'shop', 'contoso/shop'), elsewhere('rota', 'dana-r/rota')], [thread('shop', 'Newsletter', { made: 20 }), thread('rota', 'Swap two shifts', { made: 20 })])] });
    const asked = ask(given);
    expect(named(asked, 'repositories')).toEqual(['account 1/rota', 'contoso/shop']);
    expect(asked.data).not.toMatch(/dana-r/i);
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

  /** A client whose account has another name than their group, with a project that stands in a group of the person's own. */
  const renamed = (more: ReturnType<typeof project>[] = []) => facts({
    ownWorkspaces: true, workspaces: [workspace('contoso', 'Contoso', { githubOrgs: ['ctso-labs'] }), workspace('rest', 'Rest', { threadTitlePatterns: ['^rest'], trackerSources: ['linear'], fallback: true })],
    machines: [machine('Studio', [project('s', 'shop-web', 'ctso-labs/shop-web'), project('home', 'home', 'danareyes/home'), ...more], [
      thread('s', 'Newsletter', { made: 20 }), thread('home', 'Rest: Rota', { made: 20, issues: ['KI-4'] }), ...['a', 'b', 'c'].map((letter, i) => thread('s', `Step ${letter}`, { by: 'agent', pulls: [['ctso-labs/shop-web', i + 1, `KI-${i + 1} Swap`]] })),
    ])],
    board: [row('linear:linearProjects', 'Rota', null, many(4, (letter, i) => [`KI-${i + 1}`, `Swap shift ${letter}`]), 'rest')],
  });

  it.each([['', []], [', with a repository where nothing happens', [project('old', 'old', 'ctso-labs/old')]]])('names no account of a hidden group that is called otherwise, also not behind a project that they see%s', (_what, more) => {
    const given = renamed(more);
    expect(ask(given).data).toMatch(/Rota \(Linear, ctso-labs\)/);
    expect(ask(given, { hidden: new Set(['contoso']) }).data).toMatch(/Rota \(Linear\)/);
    expect(ask(given, { hidden: new Set(['contoso']) }).data).not.toMatch(/ctso/i);
  });

  it('names what a thread works for in another entry, and not all that is in there', () => {
    expect(ask(clients()).data).not.toContain('"tied"');
    const ids = new Ids(ask(tying(clients())).sent);
    const [api, boiler] = ids.rows('API', 'Boiler Shop').map((row) => ids.sent.list.find(({ id }) => id === row)!);
    expect([api.tied, boiler.tied]).toEqual([[ids.place('boiler-shop/agents')], undefined]);
  });

  it('names the whole entry where a thread works for half of both', () => {
    const { list } = ask(prices()).sent;
    const [desk, shop] = ['Price list', 'Newsletter'].map((name) => list.find((one) => one.name === name)!);
    expect([desk.tied, shop.tied]).toEqual([[shop.id], [desk.id]]);
  });

  it('does not add up weak ties across several places of another entry', async () => {
    const given = facts({
      machines: [machine('Studio', [
        ...['c1', 'c2', 'c3'].map((id) => project(id, id, `contoso/${id}`)),
        ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map((id) => project(id, id, `boiler-shop/${id}`)),
      ], [
        thread('c1', 'Contoso: Portal', { id: 'c-main', made: 20, issues: ['CT-1', 'CT-2', 'CT-3'] }),
        ...['c1', 'c2', 'c3'].map((id, i) => thread(id, `Build ${id}`, { by: 'agent', moved: 1, pulls: [[`contoso/${id}`, i + 1, `CT-${i + 1} Work`]] })),
        thread('c1', 'Link c1 to b1', { by: 'agent', moved: 1, pulls: [['boiler-shop/b1', 11, 'Ask b1']] }),
        thread('c2', 'Link c2 to b2', { by: 'agent', moved: 1, pulls: [['boiler-shop/b2', 12, 'Ask b2']] }),
        thread('b1', 'Boiler Shop HQ', { id: 'b-main', made: 20, issues: ['DR-1', 'DR-2', 'DR-3', 'DR-4', 'DR-5', 'DR-6'] }),
        ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map((id, i) => thread(id, `Ship ${id}`, { by: 'agent', moved: 1, pulls: [[`boiler-shop/${id}`, i + 20, `DR-${i + 1} Ship`]] })),
      ])],
      board: [
        row('plane:planeProjects', 'Portal', null, many(4, (letter, i) => [`CT-${i + 1}`, `Portal ${letter}`])),
        row('linear:linearProjects', 'Boiler Shop', null, many(6, (letter, i) => [`DR-${i + 1}`, `Boiler ${letter}`])),
      ],
    });
    const work = gather(given);
    const sorted = sortByRules(given, work);
    const contoso = sorted.workstreams.find((row) => row.places.some(({ id }) => work.places.get(id)?.name === 'contoso/c1'))!;
    const boiler = sorted.workstreams.find((row) => row.places.some(({ id }) => work.places.get(id)?.name === 'boiler-shop/b1'))!;
    expect(contoso.places.filter(({ id }) => work.places.get(id)?.kind === 'repository')).toHaveLength(3);
    expect(boiler.places.filter(({ id }) => work.places.get(id)?.kind === 'repository')).toHaveLength(6);
    const { sent } = ask(given);
    const sentContoso = sent.list.find(({ repositories = {} }) => Object.values(repositories).includes('contoso/c1'))!;
    const sentBoiler = sent.list.find(({ repositories = {} }) => Object.values(repositories).includes('boiler-shop/b1'))!;
    expect([sentContoso.tied, sentBoiler.tied]).toEqual([undefined, undefined]);
    // Answer agrees: neither b1 nor b2 joins Contoso.
    const got = await askPlan(given, (ids) => but(ids, [{ name: 'Portal', group: sentContoso.group, has: [sentContoso.id, ids.place('boiler-shop/b1'), ids.place('boiler-shop/b2')] }]));
    expect(withThis(got, 'contoso/c1')[0]).not.toContain('boiler-shop/b1');
    expect(withThis(got, 'contoso/c1')[0]).not.toContain('boiler-shop/b2');
  });

  it('does not offer a third client to a two-owner entry, while still tying its own linked place', () => {
    const given = facts({
      machines: [machine('Studio', [
        project('api', 'api', 'fabrikam-labs/api'),
        project('agents', 'agents', 'boiler-shop/agents'),
        project('shop', 'shop', 'contoso/shop'),
      ], [
        thread('api', 'Fabrikam: Limits', { made: 20 }),
        thread('agents', 'Fix the queue', { by: 'agent', moved: 1, pulls: [['boiler-shop/agents', 3, 'Fix the queue']] }),
        thread('agents', 'Ask the API for the keys', { by: 'agent', moved: 1, pulls: [['fabrikam-labs/api', 9, 'Ask for the keys']] }),
        thread('agents', 'Sync the shop', { by: 'agent', moved: 1, pulls: [['contoso/shop', 10, 'Sync the shop']] }),
        thread('shop', 'Contoso: Shop', { made: 20 }),
      ])],
    });
    const work = gather(given);
    const rules = sortByRules(given, work);
    const fabrikam = rules.workstreams.find((one) => one.places.some(({ id }) => work.places.get(id)?.name === 'fabrikam-labs/api'))!;
    const boiler = rules.workstreams.find((one) => one.places.some(({ id }) => work.places.get(id)?.name === 'boiler-shop/agents'))!;
    const contoso = rules.workstreams.find((one) => one.places.some(({ id }) => work.places.get(id)?.name === 'contoso/shop'))!;
    const both = { ...fabrikam, name: 'Door locks', threads: [...fabrikam.threads, ...boiler.threads], places: [...fabrikam.places, ...boiler.places] };
    const sorted = { ...rules, workstreams: [both, contoso] };
    const { text } = atOnce(asking(given, work, { sorted, settled: () => undefined, hidden: new Set() }));
    const ids = new Ids(dataOf(text));
    const [sentBoth, sentContoso] = ids.rows('Door locks', contoso.name).map((id) => ids.sent.list.find((one) => one.id === id)!);
    expect(sentBoth.both).toBe(true);
    expect(sentBoth.tied).toBeUndefined();
    expect(sentContoso.tied).toEqual([ids.place('boiler-shop/agents')]);
  });

  it('reads a row that the person put together through was when finding ties', () => {
    // 1) Person merged a second owner's repo into an own-account row: `was` has no Boiler Shop side, so Contoso is not offered.
    const added = facts({
      machines: [machine('Studio', [
        project('home', 'home', 'danareyes/home'),
        project('agents', 'agents', 'boiler-shop/agents'),
        project('shop', 'shop', 'contoso/shop'),
      ], [
        thread('home', 'Notes', { made: 20 }),
        thread('agents', 'Fix the queue', { by: 'agent', moved: 1, pulls: [['boiler-shop/agents', 3, 'Fix the queue']] }),
        thread('agents', 'Sync the shop', { by: 'agent', moved: 1, pulls: [['contoso/shop', 10, 'Sync the shop']] }),
        thread('shop', 'Contoso: Shop', { made: 20 }),
      ])],
    });
    const work1 = gather(added);
    const rules1 = sortByRules(added, work1);
    const home = rules1.workstreams.find((one) => one.places.some(({ id }) => work1.places.get(id)?.name === 'danareyes/home'))!;
    const boiler = rules1.workstreams.find((one) => one.places.some(({ id }) => work1.places.get(id)?.name === 'boiler-shop/agents'))!;
    const contoso1 = rules1.workstreams.find((one) => one.places.some(({ id }) => work1.places.get(id)?.name === 'contoso/shop'))!;
    const merged1 = { ...home, name: 'Notes', threads: [...home.threads, ...boiler.threads], places: [...home.places, ...boiler.places] };
    const { text: text1 } = atOnce(asking(added, work1, {
      sorted: { ...rules1, workstreams: [merged1, contoso1] },
      settled: (one) => (one === merged1 ? { parts: true } : undefined),
      was: (one) => (one === merged1 ? home : one), hidden: new Set(),
    }));
    const sent1 = dataOf(text1);
    const [sentMerged1, sentContoso1] = ['Notes', contoso1.name].map((name) => sent1.list.find((one) => one.name === name)!);
    expect([sentMerged1.tied, sentContoso1.tied]).toEqual([undefined, undefined]);

    // 2) Person merged a quiet second owner's repo into a tied row: `was` keeps the original tie with Contoso.
    const kept = facts({
      machines: [machine('Studio', [
        project('api', 'api', 'fabrikam-labs/api'),
        project('agents', 'agents', 'boiler-shop/agents'),
        project('shop', 'shop', 'contoso/shop'),
      ], [
        thread('api', 'Fabrikam: Limits', { made: 20 }),
        thread('api', 'Bridge shop', { by: 'agent', moved: 1, pulls: [['contoso/shop', 11, 'Bridge shop']] }),
        thread('agents', 'Fix the queue', { by: 'agent', moved: 1, pulls: [['boiler-shop/agents', 3, 'Fix the queue']] }),
        thread('shop', 'Contoso: Shop', { made: 20 }),
      ])],
    });
    const work2 = gather(kept);
    const rules2 = sortByRules(kept, work2);
    const fabrikam = rules2.workstreams.find((one) => one.places.some(({ id }) => work2.places.get(id)?.name === 'fabrikam-labs/api'))!;
    const boiler2 = rules2.workstreams.find((one) => one.places.some(({ id }) => work2.places.get(id)?.name === 'boiler-shop/agents'))!;
    const contoso2 = rules2.workstreams.find((one) => one.places.some(({ id }) => work2.places.get(id)?.name === 'contoso/shop'))!;
    const merged2 = { ...fabrikam, name: 'Limits', threads: [...fabrikam.threads, ...boiler2.threads], places: [...fabrikam.places, ...boiler2.places] };
    const { text: text2 } = atOnce(asking(kept, work2, {
      sorted: { ...rules2, workstreams: [merged2, contoso2] },
      settled: (one) => (one === merged2 ? { parts: true } : undefined),
      was: (one) => (one === merged2 ? fabrikam : one), hidden: new Set(),
    }));
    const sent2 = dataOf(text2);
    const [sentMerged2, sentContoso2] = ['Limits', contoso2.name].map((name) => sent2.list.find((one) => one.name === name)!);
    expect([sentMerged2.tied, sentContoso2.tied]).toEqual([[sentContoso2.id], [sentMerged2.id]]);
  });

  it('keeps sent ties when earlier tied places belong to an entry dropped for space', () => {
    const given = facts({
      machines: [machine('Studio', [
        ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10'].map((id) => project(id, id, `boiler-shop/${id}`)),
        project('shop', 'shop', 'contoso/shop'),
        project('desk', 'desk', 'northwind/desk'),
      ], [
        // Boiler Shop has 10 repos with agent threads only (low worth), 5 of them with PRs in contoso/shop.
        ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10'].map((id, i) => thread(id, `Ship ${id}`, {
          by: 'agent', moved: 1, pulls: [[`boiler-shop/${id}`, i + 1, `DR-${i + 1} Ship`], ...(i < 5 ? [['contoso/shop', i + 50, `Sync ${id}`] as [string, number, string]] : [])],
        })),
        // Contoso and Northwind each have open threads of the person's (high worth) and a PR tying them.
        thread('shop', 'Contoso: Shop', { id: 'c-shop', made: 20 }),
        thread('shop', 'Contoso: Checkout', { id: 'c-pay', made: 19 }),
        thread('desk', 'Northwind: Desk', { id: 'n-desk', made: 20 }),
        thread('desk', 'Northwind: Prices', { id: 'n-prices', made: 19 }),
        thread('desk', 'Bridge shop and desk', { by: 'agent', moved: 1, pulls: [['contoso/shop', 99, 'Bridge']] }),
      ])],
      board: [row('linear:linearProjects', 'Boiler Shop', null, many(10, (letter, i) => [`DR-${i + 1}`, `Boiler ${letter}`]))],
    });
    const work = gather(given);
    const rules = sortByRules(given, work);
    const boiler = rules.workstreams.find((one) => one.places.some(({ id }) => work.places.get(id)?.name === 'boiler-shop/b1'))!;
    const contoso = rules.workstreams.find((one) => one.places.some(({ id }) => work.places.get(id)?.name === 'contoso/shop'))!;
    const northwind = rules.workstreams.find((one) => one.places.some(({ id }) => work.places.get(id)?.name === 'northwind/desk'))!;
    // Put Boiler Shop first so its 5 tied places come before Northwind in `tied.get(contoso)`.
    const sorted = { ...rules, workstreams: [boiler, contoso, northwind] };
    const full = atOnce(asking(given, work, { sorted, settled: () => undefined, hidden: new Set() }));
    const twoOnly = atOnce(asking(given, work, { sorted: { ...rules, workstreams: [contoso, northwind] }, settled: () => undefined, hidden: new Set() }));
    // Pick a limit that fits Contoso and Northwind (plus reserved tied room), but not Boiler Shop.
    const limit = twoOnly.text.length + 120;
    expect(limit).toBeLessThan(full.text.length);
    const tight = atOnce(asking(given, work, { sorted, settled: () => undefined, hidden: new Set() }, limit));
    expect(tight.text.length).toBeLessThanOrEqual(limit);
    const sent = dataOf(tight.text);
    expect(sent.list.map(({ name }) => name)).toEqual([contoso.name, northwind.name]);
    const [sentContoso, sentNorthwind] = sent.list;
    expect(sentContoso.tied).toEqual([sentNorthwind.id]);
    expect(sentNorthwind.tied).toEqual([sentContoso.id]);
  });

  it('omits a found group name made from an account on another host whose login is unknown and keeps its real name when the plan names it', async () => {
    const elsewhere = (id: string, repository: string) => ({ ...project(id, id, repository), repository: { ...project(id, id, repository).repository!, key: `gitlab.com/${repository}` } });
    const given = facts({
      machines: [machine('Studio', [
        project('shop', 'shop', 'contoso/shop'),
        elsewhere('rota', 'dana-r/rota'),
        elsewhere('notes', 'dana-r/notes'),
        elsewhere('tools', 'dana-r/tools'),
      ], [
        thread('shop', 'Newsletter', { made: 20 }),
        thread('rota', 'Shift rota', { made: 20 }),
        thread('notes', 'Field notes', { made: 20 }),
        thread('tools', 'Bench tools', { made: 20 }),
      ])],
    });
    const asked = ask(given);
    expect(named(asked, 'repositories')).toEqual(['account 1/notes', 'account 1/rota', 'account 1/tools', 'contoso/shop']);
    const unnamed = asked.sent.groups.find((group) => group.name === undefined)!;
    expect(unnamed).toBeDefined();
    expect(asked.data).not.toMatch(/dana[- ]?r/i);
    for (const proposed of ['Account 1', 'External']) {
      const got = await askPlan(given, (ids) => ({
        groups: [{ id: unnamed.id, name: proposed }],
        workstreams: ids.same().workstreams,
      }));
      expect(got.sorted.groups.map(({ name }) => name)).toContain('Dana r');
      expect(got.sorted.groups.map(({ name }) => name)).not.toContain(proposed);
    }
  });

  it('yields between thing-level tie checks when rows share links without tying whole rows', () => {
    const given = tying(clients());
    const work = gather(given);
    const sorted = sortByRules(given, work);
    const steps = asking(given, work, { sorted, settled: () => undefined, hidden: new Set() });
    let yields = 0;
    while (!steps.next().done) yields++;
    const without = asking(clients(), gather(clients()), { sorted: sortByRules(clients(), gather(clients())), settled: () => undefined, hidden: new Set() });
    let baseYields = 0;
    while (!without.next().done) baseYields++;
    expect(yields).toBeGreaterThan(baseYields);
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

  /** Nothing of the one's other work is with any of the other's, and these two rows are as they were. */
  const isApart = (got: Got) => {
    for (const name of ['website', 'designs', 'security']) expect(withThis(got, `boiler-shop/${name}`)).toEqual([expect.arrayContaining(['Boiler Shop HQ'])]);
    for (const title of ['Boiler Shop HQ', 'Fabrikam: Security HQ']) for (const has of withThis(got, title)) expect(mixed({ ...got, sorted: { ...got.sorted, workstreams: got.sorted.workstreams.filter(({ threads }) => threads.some((ref) => got.work.threads.get(ref)!.title === title)) } }), has.join()).toEqual([]);
  };

  it.each<[string, (ids: Ids) => string[]]>([
    ['the website and the designs of the one', (ids) => [ids.place('boiler-shop/website'), ids.place('boiler-shop/designs')]],
    ['the security of the other', (ids) => [ids.row('Security')]],
    ['all that the one has', (ids) => [ids.row('Boiler Shop')]],
  ])('it does not bring %s along, at once or later', async (_what, more) => {
    isApart(await joining(more));
    const { result: { last }, ...got } = await joining();
    for (const open of [true, false]) {
      const again = await askPlan(tying(clients(), open), (ids) => but(ids, [{ name: 'Door locks', group: ids.group('Fabrikam labs'), has: [ids.row('Door locks'), ...more(ids)] }]), { last });
      expect(rowsOf(again).map(({ has }) => has).sort()).toEqual(rowsOf(got).map(({ has }) => has).sort());
    }
  });

  it('what comes to a part of it later stays out, although the rules have both together', async () => {
    const got = await askPlan(doors(), (ids) => but(ids, [{ name: 'Door locks', group: ids.sent.list[0].group, has: ids.sent.list.map(({ id }) => id) }]));
    const all = ['Fabrikam: Limits', 'boiler-shop/agents', 'fabrikam-labs/api', 'plane: API'];
    expect(rowsOf(got)).toEqual([{ name: 'Door locks', has: all }]);
    expect(rowsOf(await askPlan(doors(true), () => null)).map(({ has }) => has)).toContainEqual(['boiler-shop/agents', 'boiler-shop/website', 'linear: Boiler Shop']);
    const later = await askPlan(doors(true), () => null, { last: got.result.last, ask: silent });
    expect(rowsOf(later).map(({ has }) => has).sort()).toEqual([all, ['boiler-shop/website', 'linear: Boiler Shop']].sort());
    expect(locks(later)).toEqual(all);
  });

  it('what is of a third client stays out later, whatever it is called', async () => {
    const { result: { last } } = await joining();
    const { machines: [one], ...rest } = tying(clients(), false);
    const more = { ...rest, machines: [{ ...one, projects: [...one.projects, project('c-locks', 'door-locks', 'contoso/door-locks')], threads: [...one.threads, thread('c-locks', 'Contoso: Door locks', { made: 1 }), thread('c-locks', 'Contoso: Keys', { made: 1 })] }] };
    expect(locks(await askPlan(more, () => null, { last, ask: silent }))).toEqual(LOCKS);
    const got = await askPlan(more, (ids) => but(ids, [{ name: 'Door locks', group: ids.group('Fabrikam labs'), has: [ids.row('Door locks'), ids.thread('Contoso: Door locks')] }]), { last });
    expect(withThis(got, 'plane: API')).toEqual([LOCKS]);
  });

  it.each<[string, boolean, WorkFacts, string, string]>([
    ['one has a pull request of the other', true, prices(), 'Price list', 'Newsletter'],
    ['nothing of the one is in the other', false, prices('northwind/desk'), 'Price list', 'Newsletter'],
    ['both lie in one folder of the person', false, prices(), 'Northwind: Offer', 'Contoso: Offer 2027'],
    ['one has a pull request in the folder that both lie in', false, prices('contoso/shop', { pulls: [['danareyes/home', 6, 'Write the offer']] }), 'Northwind: Offer', 'Contoso: Offer 2027'],
    ['one lies in a folder of the person', false, prices(), 'Northwind: Offer', 'Newsletter'],
  ])('threads of two clients, when %s, can be one: %s', async (_what, isOne, given, one, other) => {
    const got = await askPlan(given, (ids) => but(ids, [{ name: 'Both', group: ids.sent.list[0].group, has: [ids.thread(one), ids.thread(other)] }]));
    expect(withThis(got, one).some((has) => has.includes(other))).toBe(isOne);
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
