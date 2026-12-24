import { describe, expect, it } from 'vitest';
import { clients, facts, machine, project, row, thread } from '../../__tests__/made-up-work.js';
import { gather, type WorkFacts } from './facts.js';
import { isOneOwner, Owners, type Things } from './owners.js';

/** Whose things are, by the names that a person sees. */
function know(given: WorkFacts) {
  const work = gather(given);
  const owners = new Owners(given, work);
  const placeOf = (name: string) => {
    const [kind, called] = name.includes(': ') ? name.split(': ') : [null, name];
    const [one, ...more] = [...work.places.values()].filter((place) => place.name === called && (!kind || place.kind === kind));
    if (!one || more.length) throw new Error(`${one ? 'Two places' : 'No place'} called ${name}`);
    return one.id;
  };
  const at = (...names: string[]): Things => ({ threads: [], places: names.map((name) => ({ id: placeOf(name), part: null })) });
  const by = (...titles: string[]): Things => ({ threads: [...work.threads.values()].filter(({ title }) => titles.includes(title)).map(({ ref }) => ref), places: [] });
  return { owners, at, by, accountOf: (name: string) => owners.accountOf(placeOf(name)) };
}
/** The person's threads, each in one repository, and one project of a tracker. */
const life = (threads: [repository: string, title: string, issues?: string[]][], board: WorkFacts['board'] = []) => facts({
  machines: [machine('Studio', [...new Set(threads.map(([repository]) => repository))].map((repository) => project(repository, repository.split('/').at(-1)!, repository.includes('/') ? repository : undefined)),
    threads.map(([repository, title, issues]) => thread(repository, title, { issues })))],
  board,
});

describe('whose a repository and a project is', () => {
  it('says the account of the one, and of the other the account whose repositories name its tasks', () => {
    const { accountOf } = know(clients());
    expect(accountOf('boiler-shop/agents')).toBe('boiler-shop');
    // Two projects of that tracker are named by nobody, and all that is named in it is Fabrikam's.
    expect(['Wiki', 'Agents', 'API'].map(accountOf)).toEqual(['fabrikam-labs', 'fabrikam-labs', 'fabrikam-labs']);
    expect(accountOf('Boiler Shop')).toBe('boiler-shop');
  });

  it('says nothing of the person\'s own account, and nothing of a project that nobody names', () => {
    const { accountOf } = know(clients());
    expect(accountOf('danareyes/rocket')).toBeNull();
    // Linear has a project for a client, so it holds the work for several, and a "Rocket" can be anybody's.
    expect(accountOf('Rocket')).toBeNull();
  });

  it('leaves a project to nobody when only the person\'s own repositories name it', () => {
    const { accountOf } = know(life([
      ['danareyes/garden', 'Plan the beds', ['GAR-1', 'GAR-2', 'GAR-3']], ['northwind/app', 'Northwind: App', ['APP-1', 'APP-2', 'APP-3']],
    ], [row('plane:planeProjects', 'Garden', null, [['GAR-1', 'Beds'], ['GAR-2', 'Seeds'], ['GAR-3', 'Fence']]), row('plane:planeProjects', 'App', null, [['APP-1', 'Icon'], ['APP-2', 'Menu'], ['APP-3', 'Sound']])]));
    expect(accountOf('App')).toBe('northwind');
    expect(accountOf('Garden')).toBeNull();
  });

  const platform = row('linear:linearProjects', 'Platform', null, [['NW-1', 'Menu'], ['NW-2', 'Icon'], ['NW-3', 'Sound']]);
  const rota = row('plane:planeProjects', 'Rota', null, [['ROT-1', 'Swap two shifts']]);
  const northwind: Parameters<typeof life>[0][number] = ['northwind/app', 'Fix the menu', ['NW-1', 'NW-2', 'NW-3']];
  it.each<[what: string, given: WorkFacts, expected: string | null]>([
    ['the only account that the person works in', life([['northwind/app', 'Fix the menu'], ['danareyes/notes', 'Sort them']], [rota]), 'northwind'],
    ['the only account that has nothing in the other one', life([northwind, ['contoso/www', 'Fix the footer']], [platform, rota]), 'contoso'],
    ['nobody when two accounts have nothing', life([northwind, ['contoso/www', 'Fix the footer'], ['fabrikam/lab', 'Fix the lamp']], [platform, rota]), null],
    ['nobody when it has a project for an account', life([northwind, ['contoso/www', 'Fix the footer']], [platform, rota, row('plane:planeProjects', 'Northwind shop', null, [['SHOP-1', 'Photos']])]), null],
    ['nobody when that account can be the person\'s own', { ...life([northwind, ['contoso/www', 'Fix the footer']], [platform, rota]), me: { names: [], logins: [], isUnsure: true } }, null],
  ])('gives a tracker that no branch speaks for to %s', (_what, given, expected) => {
    expect(know(given).accountOf('Rota')).toBe(expected);
  });
});

describe('whose a thread is', () => {
  it('is what stands before its name, with the account that such threads work in', () => {
    const { owners, by } = know(clients());
    expect([...owners.of(by('Fabrikam: Wiki'))]).toEqual(['fabrikam', 'fabrikam lab']);
    expect([...owners.of(by('Launch: Security'))]).toEqual(['launch']);
    expect([...owners.of(by('Boiler Shop HQ'))]).toEqual(['boiler shop']);
    expect(owners.nameOf(by('Fabrikam: Wiki'))).toBe('Fabrikam');
  });

  it('is nobody\'s for a kind of work that stands before one name alone', () => {
    const { owners, by } = know(life([['danareyes/orbit', 'Launch: Orbit'], ['danareyes/tally', 'Tally']]));
    expect([...owners.of(by('Launch: Orbit'))]).toEqual([]);
  });

  it('is not of a kind of work that is done for several clients', () => {
    const { owners, by } = know(life([['contoso/www', 'Release: Website'], ['northwind/site', 'Release: Shop'], ['northwind/site', 'Release: Blog']]));
    expect([...owners.of(by('Release: Website'))]).toEqual(['contoso']);
    expect([...owners.of(by('Release: Shop'))]).toEqual(['northwind']);
  });

  it('is of the account when a piece of work stands before its name', () => {
    const { owners, at, by } = know(life([['boiler-shop/core', 'Website: Footer'], ['fabrikam-labs/website', 'Fabrikam: Menu']]));
    expect([...owners.of(by('Website: Footer'))]).toEqual(['boiler shop']);
    expect(owners.areTwo(by('Website: Footer'), at('fabrikam-labs/website'))).toBe(true);
  });

  it('stays the same for one that names a single task of somebody else\'s', () => {
    const given = clients();
    const [studio] = given.machines;
    const { owners, at, by } = know({ ...given, machines: [{ ...studio, threads: [...studio.threads, thread('b-core', 'Boiler prices', { issues: ['WIKI-2'] })] }] });
    expect([...owners.of(by('Boiler prices'))]).toEqual(['boiler shop']);
    expect(owners.areTwo(by('Boiler prices'), at('Security'))).toBe(true);
    // With the project of that task it has something in common.
    expect(owners.areTwo(by('Boiler prices'), at('Wiki'))).toBe(false);
    expect(owners.areOthers(by('Boiler prices'), at('Wiki'))).toBe(true);
  });
});

describe('two owners', () => {
  it('are told apart whatever their things are called', () => {
    const { owners, at, by } = know(clients());
    expect(owners.areTwo(at('Agents'), at('boiler-shop/agents'))).toBe(true);
    expect(owners.areTwo(by('Launch: Security'), by('Fabrikam: Security HQ'))).toBe(true);
    expect(owners.areTwo(at('plane: Website'), at('linear: Website'))).toBe(true);
    expect(owners.areTwo(at('linear: Website'), at('boiler-shop/website'))).toBe(true);
    // The same way round or not.
    expect(owners.areTwo(at('boiler-shop/agents'), at('Agents'))).toBe(true);
  });

  it('are one where they are called alike, and where nothing says whose a thing is', () => {
    const { owners, at, by } = know(clients());
    expect(owners.areTwo(at('API'), at('fabrikam-labs/api'))).toBe(false);
    expect(owners.areOne(at('API'), at('fabrikam-labs/api'))).toBe(true);
    expect(owners.areTwo(at('Boiler Shop'), at('boiler-shop/agents'))).toBe(false);
    expect(owners.areTwo(by('Launch: Security'), at('danareyes/rocket'))).toBe(false);
    expect(owners.areOne(by('Launch: Security'), at('danareyes/rocket'))).toBe(false);
  });

  it('share what a pull request of the one does for a task of the other', () => {
    const given = clients();
    const [studio] = given.machines;
    const { owners, at } = know({ ...given, machines: [{ ...studio, threads: [...studio.threads, thread('b-agents', 'Lock it', { by: 'agent', pulls: [['boiler-shop/agents', 9, 'AG-1 Lock it']] })] }] });
    expect(owners.areTwo(at('Agents'), at('boiler-shop/agents'))).toBe(false);
    expect(owners.areTwo(at('Agents'), at('boiler-shop/website'))).toBe(true);
  });

  it('are two groups of the settings file', () => {
    const { owners, at } = know(clients({ own: true }));
    expect(owners.areTwo(at('Rocket'), at('Boiler Shop'))).toBe(true);
  });

  it.each([['Northwind', 'northwind-labs', true], ['Acme', 'acme-health', true], ['PCC', 'patient-care-centre', true], ['Launch', 'lauder', false], ['Fabrikam', 'boiler-shop', false]])('%s and %s: %s', (one, other, expected) => {
    expect(isOneOwner(one.toLowerCase().split(' '), other.split('-'))).toBe(expected);
  });
});
