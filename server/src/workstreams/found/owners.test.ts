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
const life = (threads: [repository: string, title: string, issues?: string[], more?: Parameters<typeof thread>[2]][], board: WorkFacts['board'] = []) => facts({
  machines: [machine('Studio', [...new Set(threads.map(([repository]) => repository))].map((repository) => project(repository, repository.split('/').at(-1)!, repository.includes('/') ? repository : undefined)),
    threads.map(([repository, title, issues, more]) => thread(repository, title, { issues, ...more })))],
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
  it('says nothing by what the person\'s own repositories name of all the rest that is in the tracker', () => {
    const { owners, at, accountOf } = know(life([['danareyes/notes', 'Sort them', ['GAR-1', 'GAR-2', 'GAR-3']], ['northwind/patient-app', 'Fix the login']],
      [row('plane:planeProjects', 'Garden', null, [['GAR-1', 'Beds'], ['GAR-2', 'Seeds'], ['GAR-3', 'Fence']]), row('plane:planeProjects', 'Patient app', null, [['APP-1', 'Icon']])]));
    expect([accountOf('Patient app'), accountOf('Garden')]).toEqual(['northwind', null]);
    expect(owners.areTwo(at('Patient app'), at('northwind/patient-app'))).toBe(false);
  });

  it('keeps the owner of a tracker when somebody else\'s branch names one task there', () => {
    const given = clients();
    const [studio] = given.machines;
    const lock = thread('b-agents', 'Lock it', { by: 'agent', pulls: [['boiler-shop/agents', 9, 'AG-2 Lock it', 'fix/ag-2']] });
    const pick = thread('f-app', 'Pick one', { by: 'agent', pulls: [['fabrikam-labs/app', 9, 'DR-11 Pick one', 'fix/dr-11']] });
    for (const more of [[lock], [pick], [lock, pick]]) {
      const { accountOf } = know({ ...given, machines: [{ ...studio, threads: [...studio.threads, ...more] }] });
      expect(['Security', 'Website', 'API'].map((name) => accountOf(name === 'Website' ? 'plane: Website' : name))).toEqual(['fabrikam-labs', 'fabrikam-labs', 'fabrikam-labs']);
    }
  });

  it('gives nobody a tracker because one task in another one was named by the way', () => {
    const shop = row('linear:linearProjects', 'Northwind', null, [['NW-1', 'Menu']]);
    const { accountOf } = know(life([['northwind/app', 'Fix the menu'], ['contoso/www', 'Fix the footer', ['PLA-1']], ['fabrikam/lab', 'Fix the lamp']], [shop, row('linear:linearProjects', 'Platform', null, [['PLA-1', 'Icon']]), rota]));
    expect([accountOf('Platform'), accountOf('Rota')]).toEqual(['contoso', null]);
  });

  it('says it by the name that the settings file has for a group', () => {
    const { owners, at, accountOf } = know(clients({ own: true }));
    expect(['Wiki', 'Agents', 'Boiler Shop'].map(accountOf)).toEqual(['fabrikam-labs', 'fabrikam-labs', 'boiler-shop']);
    expect(owners.ownerOf(at('Agents', 'fabrikam-labs/api'))).toBe('fabrikam-labs');
  });

  it.each<[what: string, given: WorkFacts, expected: string | null]>([
    ['nobody when a project there is called after a client whose agents work beside the person', life(
      [['northwind/website', 'Fix the menu'], ['contoso/www', 'Fix the footer', [], { by: 'agent' }]], [rota, row('plane:planeProjects', 'Contoso', null, [['CON-1', 'Photos']])],
    ), null],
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

  it.each(['Urgent', 'In progress', 'To do', 'On hold', 'This week', 'High priority', 'Follow up', 'Not started', 'Sprint 12', 'December', 'Q3'])('is not of a group of T3 that only says when: %s', (group) => {
    const { owners, by } = know(life([['misc', 'Patient app', [], { group }], ['misc', 'Tiles', [], { group: 'Kitchen' }]]));
    expect([...owners.of(by('Patient app'))]).toEqual([]);
    expect([...owners.of(by('Tiles'))]).toEqual(['kitchen']);
  });

  it('is called as the person writes it most, whatever comes first', () => {
    const threads: Parameters<typeof life>[0] = [['fabrikam-labs/wiki', 'FABRIKAM: Wiki'], ['fabrikam-labs/app', 'Fabrikam: Booking'], ['fabrikam-labs/app', 'Fabrikam: Menu']];
    for (const all of [threads, [...threads].reverse()]) {
      const { owners, at } = know(life(all));
      expect(owners.nameOf(at('fabrikam-labs/wiki'))).toBe('Fabrikam');
    }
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

describe('the one owner of a row', () => {
  it('is known when all of it is theirs, and is nobody when a part of it is not', () => {
    const { owners, at, by } = know(clients());
    const all = (...some: Things[]): Things => ({ threads: some.flatMap(({ threads }) => [...threads]), places: some.flatMap(({ places }) => [...places]) });
    expect(owners.ownerOf(all(by('Fabrikam: Wiki'), at('Wiki', 'fabrikam-labs/platform')))).toBe('fabrikam-labs');
    // The person's own account says nothing against it, and nothing by itself.
    expect(owners.ownerOf(at('fabrikam-labs/api', 'danareyes/rocket'))).toBe('fabrikam-labs');
    expect(owners.ownerOf(at('danareyes/rocket'))).toBeNull();
    expect(owners.ownerOf(at('fabrikam-labs/api', 'boiler-shop/api'))).toBeNull();
    // Linear holds the work for several, and nobody says whose the "Rocket" is.
    expect(owners.ownerOf(at('boiler-shop/api', 'Rocket'))).toBeNull();
    // "Launch" is a kind of work, not an owner.
    expect(owners.ownerOf(by('Launch: Security'))).toBeNull();
    expect(owners.namesOf('fabrikam-labs')).toEqual(['Fabrikam', 'fabrikam-labs']);
  });

  it('takes a word before titles for the whole account only when it works in several places there', () => {
    const one = know(life([['fl-care/app', 'Doorman: Bells'], ['fl-care/app', 'Doorman: Locks'], ['fl-care/site', 'Fix the footer']]));
    expect(one.owners.namesOf('fl-care')).toEqual(['fl-care']);
    expect(one.owners.productsOf('fl-care')).toEqual(['Doorman']);
    const several = know(life([['fl-care/app', 'Fabrikam: Booking'], ['fl-care/wiki', 'Fabrikam: Wiki']]));
    expect(several.owners.namesOf('fl-care')).toEqual(['Fabrikam', 'fl-care']);
    expect(several.owners.productsOf('fl-care')).toEqual([]);
  });

  it('keeps the owner of a repository when only one title there begins with another word', () => {
    const { owners, by } = know(life([
      ['fabrikam-labs/app', 'Fabrikam: Booking'], ['fabrikam-labs/app', 'Fabrikam: Wiki'],
      ['fabrikam-labs/app', 'Kitchen: Tiles'], ['fabrikam-labs/app', 'Garden: Beds'], ['fabrikam-labs/app', 'Garden: Shed'],
    ]));
    expect(owners.ownerOf(by('Kitchen: Tiles'))).toBe('fabrikam-labs');
    expect(owners.ownerOf(by('Garden: Beds'))).toBe('garden');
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

  it('are not the teams of one tracker as long as nobody is known there', () => {
    const { owners, at } = know(life([['danareyes/shop', 'Fix the cart']], [
      row('linear:linearProjects', 'Shop - Checkout', null, [['CHK-1', 'Pay by card']]), row('linear:linearProjects', 'Shop - Returns', null, [['RET-1', 'Print the label']]), row('plane:planeProjects', 'Shop', null, [['SHOP-1', 'Photos']]),
    ]));
    expect(owners.areTwo(at('Shop - Checkout'), at('Shop - Returns'))).toBe(false);
    expect(owners.areTwo(at('Shop - Checkout'), at('plane: Shop'))).toBe(true);
  });

  it('stay two for a row that has one task of the other, also where the address of the tracker has the name of its owner', () => {
    const given = clients();
    const [studio] = given.machines;
    const board = given.board.map((one) => (one.tracker === 'plane' ? { ...one, issues: one.issues.map((issue) => ({ ...issue, url: `https://plane.example/fabrikam/browse/${issue.issueKey}` })) } : one));
    const { owners, at, by } = know({ ...given, board, machines: [{ ...studio, threads: [...studio.threads, thread('b-api', 'API of the shop', { issues: ['WIKI-1'] })] }] });
    const picked = { threads: by('API of the shop').threads, places: [...at('Wiki').places].map(({ id }) => ({ id, part: { by: 'chosen' as const, text: null } })) };
    expect(owners.areTwo(picked, at('fabrikam-labs/api'))).toBe(true);
    expect([...owners.of(picked)]).toEqual(['boiler shop']);
  });

  it('are two groups of the settings file', () => {
    const { owners, at } = know(clients({ own: true }));
    expect(owners.areTwo(at('Rocket'), at('Boiler Shop'))).toBe(true);
  });

  it('are not tied by a folder or a repository of the person\'s own', () => {
    const { owners, at, by } = know(life([
      ['danareyes/home', 'Northwind: Offer'], ['danareyes/home', 'Contoso: Offer'],
      ['misc', 'Northwind: Prices'], ['misc', 'Contoso: Prices'],
    ]));
    const all = (...some: Things[]): Things => ({ threads: some.flatMap(({ threads }) => [...threads]), places: some.flatMap(({ places }) => [...places]) });
    expect(owners.areTied(all(by('Northwind: Offer'), at('danareyes/home')), all(by('Contoso: Offer'), at('danareyes/home')))).toBe(false);
    expect(owners.areTwo(all(by('Northwind: Offer'), at('danareyes/home')), all(by('Contoso: Offer'), at('danareyes/home')))).toBe(true);
    expect(owners.areTied(all(by('Northwind: Prices'), at('misc')), all(by('Contoso: Prices'), at('misc')))).toBe(false);
    expect(owners.areTwo(all(by('Northwind: Prices'), at('misc')), all(by('Contoso: Prices'), at('misc')))).toBe(true);
    // Nor does a pull request in the person's own repository tie another client there to a project.
    const served = know(life([
      ['danareyes/home', 'Northwind: Offer', ['NW-1']], ['danareyes/home', 'Contoso: Offer'],
    ], [row('linear:linearProjects', 'Billing', null, [['NW-1', 'Offer']])]));
    expect(served.owners.areTied(all(served.by('Contoso: Offer'), served.at('danareyes/home')), served.at('Billing'))).toBe(false);
  });

  it.each([['Northwind', 'northwind-labs', true], ['Acme', 'acme-health', true], ['PCC', 'patient-care-centre', true], ['Launch', 'lauder', false], ['Fabrikam', 'boiler-shop', false]])('%s and %s: %s', (one, other, expected) => {
    expect(isOneOwner(one.toLowerCase().split(' '), other.split('-'))).toBe(expected);
  });

  it('requires positive single-owner evidence without elimination guesses, repo-slug matches, or mixed-PR threads', () => {
    // Unowned Plane project when only one external account exists: findLeft guesses fl-care, positiveOwnerOf stays null.
    const single = know(life([['fl-care/app', 'Booking']], [row('plane:planeProjects', 'Garden beds', null, [['GB-1', 'Plant herbs']])]));
    expect(single.accountOf('Garden beds')).toBe('fl-care');
    expect(single.owners.positiveOwnerOf(single.at('Garden beds'))).toBeNull();
    // Conflicting known accounts are never joined by a repository slug.
    const slug = know(life([['fl-care/contoso-export', 'Export'], ['contoso/returns', 'Returns']]));
    expect(slug.owners.areOne(slug.at('contoso/returns'), slug.at('fl-care/contoso-export'))).toBe(false);
    expect(slug.owners.areOthers(slug.at('contoso/returns'), slug.at('fl-care/contoso-export'))).toBe(true);
    expect(slug.owners.positiveOwnerOf(slug.at('contoso/returns'))).toBe('contoso');
    expect(slug.owners.positiveOwnerOf(slug.at('fl-care/contoso-export'))).toBe('fl-care');
    // A loose thread with pull requests in two distinct external accounts has no single positive owner.
    const mixedPr = know(facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('misc', 'Why is this slow?', { pulls: [['fl-care/app', 1, 'Speed'], ['contoso/shop', 1, 'Sync']] }),
      ])],
    }));
    expect(mixedPr.owners.positiveOwnerOf(mixedPr.by('Why is this slow?'))).toBeNull();
    // A project served only by the person's own repository does not inherit the client that owns the rest of the tracker.
    const ownProject = know(life([
      ['danareyes/garden', 'Plan beds', ['GAR-1', 'GAR-2', 'GAR-3']],
      ['northwind/app', 'Northwind: App', ['APP-1', 'APP-2', 'APP-3', 'APP-4', 'APP-5', 'APP-6', 'APP-7', 'APP-8', 'APP-9', 'APP-10']],
    ], [
      row('plane:planeProjects', 'Garden', null, [['GAR-1', 'Beds'], ['GAR-2', 'Seeds'], ['GAR-3', 'Fence']]),
      row('plane:planeProjects', 'App', null, Array.from({ length: 10 }, (_, i) => [`APP-${i + 1}`, `Task ${i + 1}`] as [string, string])),
    ]));
    expect(ownProject.owners.positiveOwnerOf(ownProject.at('Garden'))).toBeNull();
    expect(ownProject.owners.positiveOwnerOf(ownProject.at('App'))).toBe('northwind');
    // A kind-of-work prefix ("Launch:") or T3 group ("Rollout") does not prove a client, even when most threads using it are that client's.
    const kind = know(facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'billing', 'fl-care/billing'), project('w', 'wiki', 'fl-care/wiki'), project('misc', 'projects'),
      ], [
        thread('a', 'Launch: Booking', { made: 20 }),
        thread('b', 'Launch: Billing', { made: 20 }),
        thread('w', 'Wiki', { made: 20 }),
        thread('misc', 'Launch: Garden site', { made: 2 }),
        thread('a', 'Deploy app', { made: 20, group: 'Rollout' }),
        thread('b', 'Deploy billing', { made: 20, group: 'Rollout' }),
        thread('misc', 'Garden rollout', { made: 2, group: 'Rollout' }),
        thread('misc', 'Fl care notes', { made: 2, group: 'Fl care' }),
      ])],
    }));
    expect(kind.owners.ownerOf(kind.by('Launch: Garden site'))).toBeNull();
    expect(kind.owners.positiveOwnerOf(kind.by('Launch: Garden site'))).toBeNull();
    expect(kind.owners.ownerOf(kind.by('Launch: Booking'))).toBe('fl-care');
    expect(kind.owners.positiveOwnerOf(kind.by('Launch: Booking'))).toBe('fl-care');
    expect(kind.owners.ownerOf(kind.by('Garden rollout'))).toBeNull();
    expect(kind.owners.positiveOwnerOf(kind.by('Garden rollout'))).toBeNull();
    // A T3 group called after the account itself still counts for that account.
    expect(kind.owners.ownerOf(kind.by('Fl care notes'))).toBe('fl-care');
    expect(kind.owners.positiveOwnerOf(kind.by('Fl care notes'))).toBe('fl-care');
    // Status/time prefixes ("Urgent:", "Blocked:", "Follow up:", etc.) never prove a client or rename its group.
    const status = know(facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'billing', 'fl-care/billing'), project('misc', 'projects'),
      ], [
        thread('a', 'Urgent: Booking', { made: 20 }),
        thread('b', 'Urgent: Billing', { made: 20 }),
        thread('misc', 'Urgent: Garden site', { made: 2 }),
      ])],
    }));
    expect(status.owners.ownerOf(status.by('Urgent: Garden site'))).toBeNull();
    expect(status.owners.positiveOwnerOf(status.by('Urgent: Garden site'))).toBeNull();
    expect(status.owners.namesOf('fl-care')).toEqual(['fl-care']);
  });
});
