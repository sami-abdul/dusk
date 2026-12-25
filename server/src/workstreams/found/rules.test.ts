import { describe, expect, it, vi } from 'vitest';
import { apart as sameNames, busy, clients, facts, machine, many, mixed, neighbours, project, pull, reviews, row, scattered, thread, workspace } from '../../__tests__/made-up-work.js';
import { strangers } from '../../__tests__/strangers.js';
import { gather, type WorkFacts } from './facts.js';
import { Owners } from './owners.js';
import { sortByRules } from './rules.js';
import { shareOut } from './shares.js';

/** The list as somebody would write it down: the groups, and the names in them. */
function list(given: WorkFacts) {
  const { groups, workstreams } = sortByRules(given);
  return Object.fromEntries(groups.map(({ key, name }) => [name, workstreams.filter(({ group }) => group === key).map((one) => one.name).sort()] as const)
    .filter(([, names]) => names.length));
}

/** What is in one workstream, or in a group and in none of its workstreams. Two groups can have one of a name. */
function inside(given: WorkFacts, name: string, under?: string) {
  const work = gather(given);
  const { groups, workstreams, homes } = sortByRules(given);
  const { of, loose } = shareOut(work, workstreams, homes);
  const found = workstreams.find((one) => one.name === name && (under === undefined || groups.find(({ key }) => key === one.group)!.name === under));
  const share = found ? of.get(found) : loose.get(groups.find((one) => one.name === name)!.key);
  return {
    threads: share?.threads.length ?? 0, tasks: share?.tasks.filter(({ open }) => open).map(({ issue }) => issue.issueKey) ?? [], pulls: share?.pulls.map(({ shown }) => shown.number) ?? [],
    places: found?.places.map(({ id, part }) => `${work.places.get(id)!.name}${part ? ` by ${part.by}${part.text ? ` ${part.text}` : ''}` : ''}`) ?? [],
  };
}

describe('a busy life', () => {
  it('comes out as a colleague would write it down', () => {
    expect(list(busy())).toEqual({
      Personal: ['Birthday party', 'Health insurance offers', 'Lisbon trip', 'Marathon training', 'Taxes 2026', 'Wohnungssuche'],
      Northwind: ['Billing', 'Data cleanup', 'Exports', 'Patient app', 'Reports', 'Staff portal'],
      Contoso: ['Shop', 'Website relaunch'],
    });
  });

  it('puts one piece of work together from several machines, repositories and projects', () => {
    expect(inside(busy(), 'Patient app')).toMatchObject({ threads: 14, places: ['northwind/patient-app', 'northwind/patient-app-ios'] });
    expect(inside(busy(), 'Shop')).toMatchObject({
      threads: 21, tasks: ['SHOP-1', 'CHK-1', 'RET-1'], places: ['Shop', 'Shop – Checkout', 'Shop – Returns', 'contoso/shop-web', 'contoso/shop-api'],
    });
    expect(inside(busy(), 'Website relaunch')).toMatchObject({ tasks: ['WEB-1', 'WEB-2'], pulls: [7] });
  });

  it('shares one project out by what its tasks say, and guesses nothing', () => {
    expect(inside(busy(), 'Billing')).toMatchObject({ tasks: ['NW-31', 'NW-32'], pulls: [88], places: ['Platform by start Billing', 'northwind/platform'] });
    expect(inside(busy(), 'Staff portal')).toMatchObject({ tasks: ['NW-33', 'NW-34'], pulls: [], places: ['Platform by name Staff portal', 'northwind/platform'] });
    expect(inside(busy(), 'Reports').tasks).toEqual(['NW-35']);
    expect(inside(busy(), 'Exports').tasks).toEqual(['NW-36']);
    expect(inside(busy(), 'Northwind')).toMatchObject({ tasks: ['NW-37'], pulls: [90] });
  });

  it.each([false, true])('leaves a task in the project that the person put it into, whatever its title begins with (settings file: %s)', (own) => {
    const given = clients({ own });
    const desk = row('plane:planeProjects', 'Front desk', null, [
      ['FD-1', 'Ask for the name'], ['FD-2', 'Booking: a form for it'], ['FD-3', 'API: let it in'], ['FD-4', 'Ring twice'], ['FD-5', 'Write down the hours'],
    ], own ? 'fabrikam' : 'work');
    for (const board of [[desk, ...given.board], [...given.board, desk]]) {
      expect(inside({ ...given, board }, 'Front desk')).toMatchObject({ tasks: ['FD-1', 'FD-2', 'FD-3', 'FD-4', 'FD-5'], places: ['Front desk'] });
      expect([inside({ ...given, board }, 'Booking').tasks, inside({ ...given, board }, 'API').tasks]).toEqual([['BOOK-1'], ['API-1']]);
    }
    // A thread that names one works on it.
    const [studio] = given.machines;
    const named = { ...given, board: [...given.board, desk], machines: [{ ...studio, threads: [...studio.threads, thread('f-app', 'Let them in', { by: 'agent', from: 'Studio:booking', issues: ['FD-3'] })] }] };
    expect(inside(named, 'Booking')).toMatchObject({ tasks: ['BOOK-1', 'FD-3'], places: ['Booking', 'Front desk by chosen', 'fabrikam-labs/app'] });
  });

  it('is the same list whatever comes first', () => {
    const given = busy();
    const turned = { ...given, board: [...given.board].reverse(), machines: [...given.machines].reverse().map((one) => ({ ...one, threads: [...one.threads].reverse(), projects: [...one.projects].reverse() })) };
    expect(list(turned)).toEqual(list(given));
  });

  it('never names a machine, a folder or a repository', () => {
    const { groups, workstreams } = sortByRules(busy());
    for (const name of [...groups, ...workstreams].map((one) => one.name)) expect(name).not.toMatch(/studio|laptop|no project|[-_/]|\bhq\b|misc/i);
  });
});

/** Has a settings file with groups of their own, and one Linear team for everything at the clinic. */
const settled = () => facts({
  ownWorkspaces: true,
  workspaces: [
    workspace('clinic', 'Clinic', { threadTitlePatterns: ['clinic'], trackerSources: ['linear'], linearTeams: ['Clinic'], githubOrgs: ['clinic-labs'] }),
    workspace('agency', 'Agency', { threadTitlePatterns: ['agency'], trackerSources: ['linear', 'plane'], fallback: true }),
    workspace('home', 'Home', { threadTitlePatterns: ['house'] }),
  ],
  machines: [
    machine('Studio', [project('api', 'clinic-api', 'clinic-labs/clinic-api'), project('app', 'clinic-app', 'clinic-labs/clinic-app'), project('all', 'projects')], [
      thread('all', 'Clinic HQ', { made: 60, pinned: true }),
      thread('api', 'Clinic: Patient records', { id: 'records', made: 30, issues: ['CL-1'] }), thread('api', 'Clinic: Billing', { made: 22, issues: ['CL-3'] }),
      thread('app', 'Clinic: Booking', { id: 'booking', made: 19 }), thread('app', 'Clinic: Doctor notes', { made: 12, issues: ['CL-7'] }),
      thread('all', 'Agency / Launch', { made: 9 }), thread('all', 'House repairs', { made: 9 }),
      ...many(4, (letter) => thread('api', `Write test ${letter}`, { by: 'agent', under: 'records' })), ...many(4, (letter) => thread('api', `Speed ${letter}`, { by: 'agent', under: 'booking' })),
    ]),
    machine('Laptop', [project('site', 'launch-site', 'agency/launch-site')], [thread('site', 'Launch: press kit', { made: 5 })]),
  ],
  board: [
    row('linear:linearTeams', 'Clinic', null, [
      ['CL-1', 'Patient records: import'], ['CL-2', 'Patient records: export'], ['CL-3', 'Refund bills that were paid twice'], ['CL-4', 'Billing: VAT'], ['CL-5', 'Booking: reminders'],
      ['CL-6', 'Reminders in booking by text message'], ['CL-7', 'Doctor notes by voice'], ['CL-8', 'Renew the domain', { by: 'Dana Reyes' }],
    ], 'clinic'),
    row('plane:planeProjects', 'Launch', null, [['LA-1', 'Pick a date', { by: 'Dana Reyes' }]], 'agency'),
    row('plane:planeProjects', 'Launch - Site', null, [['LS-1', 'Hero']], 'agency'), row('plane:planeProjects', 'Launch - Press', null, [['LP-1', 'Papers to ask']], 'agency'),
  ],
});

/** Many threads of agents, one repository for everything, a tracker with a project over the others, and a settings file with three groups. */
const crowded = () => facts({
  ownWorkspaces: true,
  workspaces: [
    workspace('acme', 'Acme', { threadTitlePatterns: ['acme'], trackerSources: ['plane'], githubOrgs: ['acme'], fallback: true }),
    workspace('launch', 'Acme: Launch', { threadTitlePatterns: ['^launch'], githubRepos: ['acme/rocket'] }),
    workspace('globex', 'Globex Clinic', { threadTitlePatterns: ['globex'], trackerSources: ['linear'], linearTeams: ['Globex'], githubOrgs: ['globex'] }),
  ],
  machines: [machine('Studio', [
    project('all', 'platform', 'acme/platform'), project('rocket', 'rocket', 'acme/rocket'), project('engine', 'engine-core', 'acme/engine-core'), project('cart', 'cart', 'acme/cart'),
    project('old', 'Billing-Api-V2', 'acme/Billing-Api-V2'), project('clinic', 'clinic-app', 'globex/clinic-app'), project('pod', 'podcast', 'danareyes/podcast'), project('home', 'things'),
  ], [
    thread('all', 'Acme HQ', { id: 'acme', pinned: true, made: 60 }),
    ...many(4, (letter, i) => thread('all', `Move page ${letter}`, { by: 'agent', from: 'Studio:acme', branch: `boiler-shop/page-${letter}`, pulls: [['acme/platform', 40 + i, `Move page ${letter}`, `boiler-shop/page-${letter}`]] })),
    thread('all', 'Security HQ', { id: 'security', made: 30, issues: ['SEC-1'] }), thread('all', 'KNOW HQ', { id: 'know', made: 25 }),
    ...many(3, (letter, i) => thread('all', `Write article ${letter}`, { by: 'agent', from: 'Studio:know', issues: [`KNOW-${i + 1}`] })),
    thread('all', 'Acme: Studio & Garden', { id: 'both', made: 25 }), thread('all', 'Lay the lawn', { by: 'agent', from: 'Studio:both', issues: ['GAR-1'] }),
    thread('all', 'Paint the walls', { by: 'agent', from: 'Studio:both', issues: ['STU-1'] }),
    thread('all', 'Health HQ', { id: 'health', made: 12 }), thread('all', 'Acme: Reporting', { id: 'reporting', made: 12, issues: ['DWH-1', 'DWH-2'] }),
    thread('rocket', 'Launch: Rocket', { made: 12 }), thread('rocket', 'Launch: Security', { made: 12 }), thread('rocket', 'Launch HQ', { made: 40 }),
    thread('engine', 'Orbit HQ', { made: 1 }), thread('cart', 'Checkout rewrite', { id: 'cart', by: 'agent', made: 9, said: 1 }),
    ...many(5, (letter) => thread('cart', `Checkout step ${letter}`, { by: 'agent', under: 'cart' })), thread('cart', 'Read the logs', { by: 'agent' }),
    ...many(7, (letter) => thread('old', `Tidy file ${letter}`, { by: 'agent', made: 50, moved: 45 })),
    thread('clinic', 'Globex: Booking', { made: 30 }), thread('pod', 'Podcast', { made: 9, pinned: true }), thread('home', 'Marathon training', { made: 50 }), thread('home', 'Taxes 2026', { made: 9 }),
  ])],
  board: [
    row('plane:planeProjects', 'Acme', null, [['ACME-1', 'Renew the insurance'], ['ACME-2', 'Security badge for the door']], 'acme'),
    row('plane:planeModules', 'Newsletter', 'Acme', [['ACME-3', 'January issue'], ['ACME-4', 'Health tips for winter']], 'acme'),
    row('plane:planeModules', 'Trade fair', 'Acme', [['ACME-5', 'Book the booth']], 'acme'),
    row('plane:planeModules', 'Old website', 'Acme', [['ACME-6', 'Turn it off', { state: 'completed', by: 'Dana Reyes', moved: 60 }]], 'acme'),
    row('plane:planeModules', '18 Nov 2026', 'Acme', [['ACME-7', 'Call the bank'], ['ACME-8', 'Health check of the server']], 'acme'),
    row('plane:planeProjects', 'Studio rebuild', null, [['STU-1', 'Walls'], ['STU-2', 'Lights']], 'acme'),
    row('plane:planeProjects', 'Garden', null, [['GAR-1', 'Lawn'], ['GAR-2', 'Health of the trees'], ['GAR-3', 'Pond'], ['GAR-4', 'Fence']], 'acme'),
    row('plane:planeProjects', 'Knowledge base', null, [['KNOW-1', 'How we hire'], ['KNOW-2', 'How we bill'], ['KNOW-3', 'Security at home'], ['KNOW-4', 'Holidays']], 'acme'),
    row('plane:planeProjects', 'Data warehouse', null, [['DWH-1', 'Load the orders'], ['DWH-2', 'Load the stock'], ['DWH-3', 'Security of the exports'], ['DWH-4', 'Costs']], 'acme'),
    row('plane:planeProjects', 'Compliance', null, [['SEC-1', 'Security audit'], ['SEC-2', 'Health and safety plan']], 'acme'),
    row('linear:linearTeams', 'Globex', null, [['GLO-1', 'Booking: reminders'], ['GLO-2', 'Booking: waiting list'], ['GLO-3', 'Doctor notes: templates'], ['GLO-4', 'Doctor notes: voice'], ['GLO-5', 'New sign at the door']], 'globex'),
  ],
});

describe('a crowded life', () => {
  it('has a row for each thing somebody works on, and none for a group, a date or what is over', () => {
    expect(list(crowded())).toEqual({
      Acme: ['Boiler shop', 'Checkout rewrite', 'Garden', 'Health', 'Knowledge base', 'Newsletter', 'Orbit', 'Reporting', 'Security', 'Studio', 'Trade fair'],
      'Acme: Launch': ['Rocket', 'Security'],
      'Globex Clinic': ['Booking', 'Doctor notes'],
      Personal: ['Marathon training', 'Podcast', 'Taxes 2026'],
    });
  });

  it('leaves what is about all of a group with the group', () => {
    expect(inside(crowded(), 'Acme')).toMatchObject({ tasks: ['ACME-1', 'ACME-2', 'ACME-7', 'ACME-8'], pulls: [] });
    expect(sortByRules(crowded()).groups.map(({ name, threads }) => [name, threads.length])).toEqual([['Acme', 1], ['Acme: Launch', 1], ['Globex Clinic', 0], ['Personal', 0]]);
    expect(inside(crowded(), 'Boiler shop')).toMatchObject({ threads: 4, pulls: [40, 41, 42, 43], places: ['acme/platform'] });
  });

  it('puts a thread about two projects into both, and each agent into the one it works on', () => {
    expect(inside(crowded(), 'Studio')).toMatchObject({ threads: 2, tasks: ['STU-1', 'STU-2'], places: ['Studio rebuild', 'acme/platform'] });
    expect(inside(crowded(), 'Garden')).toMatchObject({ threads: 2, tasks: ['GAR-1', 'GAR-2', 'GAR-3', 'GAR-4'], places: ['Garden', 'acme/platform'] });
  });

  it('takes no task for a word that many titles have', () => {
    expect(inside(crowded(), 'Security', 'Acme')).toMatchObject({ tasks: ['SEC-1', 'SEC-2'], places: ['Compliance', 'acme/platform'] });
    expect(inside(crowded(), 'Health').tasks).toEqual([]);
    expect(inside(crowded(), 'Security', 'Acme: Launch').places).toEqual(['acme/rocket']);
  });

  it('gives a project whole to the only thread that works on it', () => {
    expect(inside(crowded(), 'Reporting').tasks).toEqual(['DWH-1', 'DWH-2', 'DWH-3', 'DWH-4']);
    expect(inside(crowded(), 'Knowledge base')).toMatchObject({ threads: 4, tasks: ['KNOW-1', 'KNOW-2', 'KNOW-3', 'KNOW-4'] });
  });

  it('counts a thread of an agent as the person\'s once they write in it', () => {
    expect(inside(crowded(), 'Checkout rewrite')).toMatchObject({ threads: 7, places: ['acme/cart'] });
  });
});

/** The settings of somebody with a client that is kept apart, and nothing in them yet. */
const apart = {
  ownWorkspaces: true,
  workspaces: [
    workspace('abc', 'ABC', { githubOrgs: ['abc'], trackerSources: ['plane'], isolated: true }), workspace('globex', 'Globex', { githubOrgs: ['globex'], trackerSources: ['linear'], fallback: true }),
  ],
};

describe('a life with a client that is kept apart', () => {
  it('has their work and nobody else\'s under each', () => {
    expect(list(mixed())).toEqual({
      ABC: ['Checking the old exports', 'Command Centre', 'Consent', 'Devices', 'Insurance', 'Intake', 'Lab orders', 'Recorder', 'Training', 'Web', 'What Wiki knows'],
      Globex: ['Invoices', 'Orbit tools', 'Rocket'],
    });
  });

  it('follows the settings file and not a word in the name of a repository', () => {
    expect(inside(mixed(), 'Intake')).toMatchObject({ threads: 7, places: ['abc-laboratories/abc-api', 'abc-laboratories/patient-portal'] });
  });

  it('lets no thread and no pull request over the border', () => {
    expect(inside(mixed(), 'Invoices')).toMatchObject({ threads: 4, pulls: [3], places: ['Money flows', 'globex/billing-service'] });
    expect(inside(mixed(), 'ABC').pulls).toEqual([70]);
  });

  it('finds the person\'s main thread by the letters of its project, whatever that is called', () => {
    expect(inside(mixed(), 'What Wiki knows')).toMatchObject({ threads: 10, tasks: ['WIKI-1', 'WIKI-2'] });
  });

  it('gives a repository to the project of its name, and those of an owner to the project of the owner\'s name', () => {
    expect(inside(mixed(), 'Recorder')).toMatchObject({ threads: 4, places: ['Recorder', 'abc-laboratories/recorder'] });
    expect(inside(mixed(), 'Orbit tools')).toMatchObject({ pulls: [9, 5], places: ['Orbit tools', 'orbit-tools/cli', 'orbit-tools/docs'] });
  });

  it('makes a row of each larger project of a big family, and leaves the rest with the group', () => {
    expect(inside(mixed(), 'Devices')).toMatchObject({ places: ['Rollout - Devices'], tasks: ['DEV-0', 'DEV-1', 'DEV-2', 'DEV-3', 'DEV-4'] });
    expect(inside(mixed(), 'ABC').tasks).toEqual(['RO-1', 'RO-2', 'LAB-1']);
  });

  it('gives a project to the only thread in its repository when most of its tasks begin with that name', () => {
    const { workstreams } = sortByRules(mixed());
    expect(workstreams.find(({ name }) => name === 'Invoices')).toMatchObject({ others: ['Money flows'], namedBy: 'rule' });
    expect(inside(mixed(), 'Invoices').tasks).toEqual(['GLO-1', 'GLO-2', 'GLO-3', 'GLO-4']);
  });

  it('gives a workstream no thread from over the border, also when its group is known late', () => {
    expect(sortByRules(facts({
      ...apart,
      machines: [machine('Studio', [project('n', 'notes'), project('a', 'api', 'abc/api')], [
        thread('n', 'Invoices', { id: 'invoices', made: 30 }), thread('a', 'Copy the login', { by: 'agent', from: 'Studio:invoices' }),
      ])],
      board: [row('linear:linearProjects', 'Invoices', null, [['GLO-1', 'Try again']], 'globex')],
    })).workstreams).toMatchObject([{ name: 'Invoices', group: 'globex', threads: ['Studio:invoices'] }]);
  });

  it('makes a row of a repository in which the person only has a thread from over the border', () => {
    expect(list(facts({
      ...apart,
      machines: [machine('Studio', [project('e', 'engine', 'globex/engine')], [
        thread('e', 'ABC: Consent', { made: 20 }), thread('e', 'Tidy the core', { by: 'agent', pulls: [['globex/engine', 8, 'Tidy the core']] }),
      ])],
    }))).toEqual({ ABC: ['Consent'], Globex: ['Engine'] });
  });

  it('ties a number that two trackers have to the task in the group of the repository', () => {
    const given = facts({
      ...apart,
      machines: [machine('Studio', [project('a', 'api', 'abc/api'), project('n', 'notes')], [
        thread('a', 'Consent', { made: 20, branch: 'fix/app-12' }), thread('n', 'Look at APP-12', { made: 1 }),
      ])],
      board: [row('plane:planeProjects', 'Clinic app', null, [['APP-12', 'Ask again']], 'abc'), row('linear:linearProjects', 'Shop app', null, [['APP-12', 'Pay by card']], 'globex')],
    });
    expect([...gather(given).threads.values()].map(({ tasks }) => [...tasks])).toEqual([['plane:APP-12'], []]);
  });

  it('loses no open thread of the person\'s', () => {
    for (const given of [busy(), settled(), crowded(), mixed()]) {
      const { groups, workstreams } = sortByRules(given);
      const placed = new Set([...groups, ...workstreams].flatMap(({ threads }) => threads));
      expect([...gather(given).threads.values()].filter(({ own, settled: closed, ref }) => own && !closed && !placed.has(ref))).toEqual([]);
    }
  });
});

/** The two clients with more threads on their machine, or with other projects. */
const clientsWith = (threads: Parameters<typeof machine>[2], more: Partial<WorkFacts> = {}) => {
  const given = clients();
  const [studio] = given.machines;
  return { ...given, machines: [{ ...studio, threads: [...studio.threads, ...threads] }], ...more };
};

describe('two owners who call their things alike', () => {
  const repositories = ['core', 'agents', 'website', 'api', 'security', 'designs'].map((name) => `boiler-shop/${name}`).sort();

  it('have two workstreams of a name', () => {
    expect(list(clients())).toEqual({
      Fabrikam: ['API', 'Agents', 'Booking', 'Security', 'Website', 'Wiki'], Personal: ['Boiler Shop', 'Launch security', 'Rocket', 'Website in Linear'],
    });
    const shop = inside(clients(), 'Boiler Shop');
    expect(shop.tasks).toEqual(['DR-1', 'DR-2', 'DR-3', 'DR-4', 'DR-5']);
    expect(shop.places.sort()).toEqual(['Boiler Shop', ...repositories]);
    expect(inside(clients(), 'Agents')).toMatchObject({ tasks: ['AG-1', 'AG-2', 'AG-3', 'AG-4'], places: ['Agents'] });
    expect(inside(clients(), 'API').places).toEqual(['API', 'fabrikam-labs/api']);
    expect(inside(clients(), 'Security')).toMatchObject({ threads: 1, tasks: ['SEC-1', 'SEC-2'], places: ['Security', 'fabrikam-labs/platform'] });
    expect(inside(clients(), 'Launch security')).toMatchObject({ threads: 1, tasks: [], places: ['danareyes/rocket'] });
    expect([inside(clients(), 'Website').tasks, inside(clients(), 'Website in Linear').tasks]).toEqual([['WEB-1'], ['DR-21']]);
  });

  it('have the same with a settings file that says whose is whose', () => {
    expect(list(clients({ own: true }))).toEqual({
      Fabrikam: ['API', 'Agents', 'Booking', 'Security', 'Website', 'Wiki'], Launch: ['Rocket', 'Security', 'Website'], 'Boiler Shop': ['API', 'Agents', 'Designs', 'Security', 'Website'],
    });
  });

  it.each<[life: string, given: WorkFacts]>([
    ['busy', busy()], ['scattered', scattered()], ['neighbours', neighbours()], ['mixed', mixed()], ['apart', sameNames()], ['settled', settled()], ['clients', clients()], ['clients with a settings file', clients({ own: true })],
  ])('share no workstream that nothing ties, in any life: %s', (_life, given) => {
    const work = gather(given);
    const owners = new Owners(given, work);
    expect(sortByRules(given, work).workstreams.flatMap((one) => strangers(owners, work, one))).toEqual([]);
  });

  it('leave alone what can be anybody\'s when both have something of that name, whichever comes first', () => {
    const names = ['misc', 'northwind/app', 'contoso/www', 'northwind/website', 'contoso/website', 'danareyes/website'];
    const projects = names.map((name) => project(name, name.split('/').at(-1)!, name.includes('/') ? name : undefined));
    const booking = ['misc', 'northwind/app', 'contoso/www'].map((name) => thread(name, 'Patient booking', { id: `booking-${name}`, made: 20, pinned: name === 'misc' }));
    const looks = ['northwind/website', 'danareyes/website', 'contoso/website'].map((name) => thread(name, 'Look at it', { id: `look-${name}`, by: 'agent', moved: 1, pulls: [[name, 4, 'A small step']] }));
    for (const turn of [0, 1, 2]) {
      const turned = <T>(all: readonly T[]) => [...all.slice(turn), ...all.slice(0, turn)];
      const given = facts({ machines: [machine('Studio', turned(projects), [...turned(booking), ...turned(looks)])] });
      const { workstreams } = sortByRules(given);
      expect(workstreams.map(({ threads }) => threads.filter((ref) => ref.includes('booking'))).filter(({ length }) => length).map((refs) => refs.join()).sort())
        .toEqual(['Studio:booking-contoso/www', 'Studio:booking-misc', 'Studio:booking-northwind/app']);
      expect(workstreams.filter(({ places }) => places.some(({ id }) => id.endsWith('/website'))).map(({ places }) => places.map(({ id }) => id).join()).sort())
        .toEqual(['contoso', 'danareyes', 'northwind'].map((owner) => `repository:github.com/${owner}/website`));
    }
  });

  /** Two clients with something of one name, and a thread in a folder that has it too. */
  const loose = (name: string, board: WorkFacts['board'], repository: string) => sortByRules(facts({
    machines: [machine('Studio', [project('misc', 'projects'), project('n', 'app', 'northwind/app'), project('c', repository.split('/').at(-1)!, repository)], [
      thread('misc', name, { id: 'loose', made: 20, pinned: true }), thread('n', 'Fix the menu', { made: 3 }), thread('c', 'Look at it', { by: 'agent', moved: 1, pulls: [[repository, 4, 'A small step']] }),
    ])],
    board: board.map((one) => ({ ...one, issues: one.issues.map((issue) => ({ ...issue, url: `https://plane.example/northwind/browse/${issue.issueKey}` })) })),
  })).workstreams.find(({ threads }) => threads.includes('Studio:loose'))!.places.map(({ id }) => id);
  it.each<[what: string, name: string, board: WorkFacts['board'], repository: string]>([
    ['a name of two words', 'Patient booking', [row('plane:planeProjects', 'Patient booking', null, [['PB-1', 'Reminders']])], 'contoso/patient-booking'],
    ['a name of one word', 'Website', [row('plane:planeProjects', 'Website', null, [['WEB-1', 'Menu']])], 'contoso/website'],
    ['a longer name', 'Patient booking tablets', [row('plane:planeProjects', 'Patient booking', null, [['PB-1', 'Reminders']])], 'contoso/patient-booking'],
    ['the name that several projects begin with', 'Shop', [row('plane:planeProjects', 'Shop - Checkout', null, [['CHK-1', 'Pay by card']]), row('plane:planeProjects', 'Shop - Returns', null, [['RET-1', 'Labels']])], 'contoso/shop'],
    ['the whole name of one of those projects', 'Shop checkout', [row('plane:planeProjects', 'Shop - Checkout', null, [['CHK-1', 'Pay by card']]), row('plane:planeProjects', 'Shop - Returns', null, [['RET-1', 'Labels']])], 'contoso/shop-checkout'],
  ])('take in no thread that can be anybody\'s: %s', (_what, name, board, repository) => {
    expect(loose(name, board, repository)).toEqual(['t3_project:Studio:misc']);
  });

  it('give a repository of the person\'s own to neither of two owners who have its whole name', () => {
    const [name, theirs, own] = ['patient-booking-app', 'contoso/patient-booking-app', 'danareyes/patient-booking-app'];
    const [app] = [row('plane:planeProjects', 'Patient booking app', null, [['PB-1', 'Reminders']])].map((one) => ({ ...one, issues: one.issues.map((issue) => ({ ...issue, url: 'https://plane.example/northwind/browse/PB-1' })) }));
    const look = (repository: string) => thread(repository, 'Look at it', { by: 'agent', moved: 1, pulls: [[repository, 4, 'A small step']] });
    const { workstreams } = sortByRules(facts({ machines: [machine('Studio', [project('n', 'app', 'northwind/app'), project(theirs, name, theirs), project(own, name, own)], [thread('n', 'Fix the menu', { made: 3 }), look(theirs), look(own)])], board: [app] }));
    expect(workstreams.map(({ places }) => places.map(({ id }) => id).filter((id) => id.includes('booking')).join()).filter(Boolean).sort()).toEqual(['plane:planeProjects:patient-booking-app', `repository:github.com/${theirs}`, `repository:github.com/${own}`]);
  });

  it('are asked for once, and not for every two of hundreds of threads with one title', () => {
    const asked = vi.spyOn(Owners.prototype, 'areTwo');
    sortByRules(facts({ machines: [machine('Studio', [project('n', 'app', 'northwind/app')], many(300, () => thread('n', 'Booking', { made: 3 })))] }));
    expect(asked.mock.calls.length).toBeLessThan(3000);
    asked.mockRestore();
  });

  it('leave a folder alone whose name goes on in the work of two owners, whichever of the works comes first', () => {
    const [plane, linear] = [row('plane:planeProjects', 'Patient booking tablets', null, [['PB-1', 'Reminders']]), row('linear:linearProjects', 'Patient booking phones', null, [['DR-1', 'Ring back']])];
    const machines = [machine('Studio', [project('misc', 'projects'), project('booking', 'Patient booking')], [thread('misc', 'Patient booking paper', { made: 20, pinned: true }), thread('booking', 'Look at it', { made: 2 })])];
    for (const board of [[plane, linear], [linear, plane]]) expect(inside(facts({ machines, board }), 'Patient booking')).toMatchObject({ threads: 1, places: ['Patient booking'] });
  });

  it('have the same names whichever tool answers first', () => {
    const [website, site] = [row('plane:planeProjects', 'Website', null, [['WEB-1', 'Start page'], ['WEB-2', 'Menu'], ['WEB-3', 'Footer']]), row('linear:linearProjects', 'Website', null, [['DR-1', 'Photos'], ['DR-2', 'Prices'], ['DR-3', 'Map']])];
    const machines = [machine('Studio', [project('n', 'app', 'northwind/app'), project('c', 'www', 'contoso/www')], [
      thread('n', 'Fix the menu', { made: 3, issues: ['WEB-1', 'WEB-2', 'WEB-3'] }), thread('c', 'Fix the map', { made: 3, issues: ['DR-1', 'DR-2', 'DR-3'] }),
    ])];
    const [one, other] = [[website, site], [site, website]].map((board) => facts({ machines, board }));
    expect(list(other)).toEqual(list(one));
    expect([inside(other, 'Website').tasks, inside(one, 'Website').tasks]).toEqual([['DR-1', 'DR-2', 'DR-3'], ['DR-1', 'DR-2', 'DR-3']]);
    expect(Object.values(list(one)).flat()).toEqual(['Northwind website', 'Website']);
  });

  it('are the same whatever comes first', () => {
    for (const given of [clients(), clientsWith([thread('misc', 'Website', { made: 20 }), thread('misc', 'API', { made: 20 })])]) {
      const turned = { ...given, board: [...given.board].reverse(), machines: given.machines.map((one) => ({ ...one, threads: [...one.threads].reverse(), projects: [...one.projects].reverse() })) };
      expect(list(turned)).toEqual(list(given));
    }
  });

  it('share one that a pull request of the one ties to a task of the other', () => {
    const tied = clientsWith([thread('b-agents', 'Lock it', { by: 'agent', pulls: [['boiler-shop/agents', 9, 'AG-1 Lock it', 'fix/ag-1']] })]);
    expect(inside(tied, 'Agents').places).toEqual(['Agents', 'boiler-shop/agents']);
    expect(inside(tied, 'Boiler Shop').places).not.toContain('Agents');
  });

  it('give one task that a thread names by the way, and not all of its project', () => {
    const [agents, ...board] = clients().board.filter(({ title }) => title === 'Agents').concat(clients().board.filter(({ title }) => title !== 'Agents'));
    const few = { ...agents, issues: agents.issues.slice(0, 3) };
    const given = clientsWith([thread('b-core', 'Boiler prices', { made: 20, pinned: true, issues: ['AG-1'] })], { board: [few, ...board] });
    expect(inside(given, 'Boiler prices')).toMatchObject({ tasks: ['AG-1'], places: ['Agents by chosen', 'boiler-shop/core'] });
    expect(inside(given, 'Agents').tasks).toEqual(['AG-2', 'AG-3']);
    // Whoever names most of it works on it.
    const most = clientsWith([thread('b-core', 'Boiler prices', { made: 20, pinned: true, issues: ['AG-1', 'AG-2'] })], { board: [few, ...board] });
    expect(inside(most, 'Boiler prices').tasks).toEqual(['AG-1', 'AG-2', 'AG-3']);
  });

  it('leave a thread alone that both have something for, when nothing says whose it is', () => {
    const given = clientsWith([thread('misc', 'Website', { id: 'loose', made: 20 })]);
    const work = gather(given);
    const loose = sortByRules(given, work).workstreams.find(({ threads }) => threads.includes('Studio:loose'))!;
    expect(loose.places.map(({ id }) => work.places.get(id)!.name)).toEqual(['projects']);
  });

  it('share out a project that is no work of its own among the work of its owner only', () => {
    const given = clientsWith([thread('b-core', 'Lamps', { made: 20, pinned: true }), thread('f-app', 'Fabrikam: Doors', { made: 20 })], {
      board: [...clients().board, row('plane:planeProjects', 'Autumn', null, [
        ['AU-1', 'Lamps: brighter ones'], ['AU-2', 'Lamps: a new switch'], ['AU-3', 'Doors: a new lock'], ['AU-4', 'Doors: paint them'], ['AU-5', 'Booking: by phone'], ['AU-6', 'Booking: in groups'],
      ])],
    });
    // The group for the rest does not say whose they are, so the name does.
    expect(inside(given, 'Boiler shop lamps')).toMatchObject({ threads: 1, tasks: [], places: ['boiler-shop/core'] });
    expect(inside(given, 'Lamps', 'Fabrikam')).toMatchObject({ threads: 0, tasks: ['AU-1', 'AU-2'], places: ['Autumn by start Lamps'] });
    expect(inside(given, 'Doors').tasks).toEqual(['AU-3', 'AU-4']);
    expect(inside(given, 'Booking').tasks).toEqual(['BOOK-1', 'AU-5', 'AU-6']);
  });

  it('are nobody\'s in a life without a client, where two teams have a part of one shop', () => {
    const board = [row('linear:linearProjects', 'Shop - Checkout', null, [['CHK-1', 'Pay by card']]), row('linear:linearProjects', 'Shop - Returns', null, [['RET-1', 'Print the label']])];
    const of = (threads: Parameters<typeof machine>[2]) => facts({ machines: [machine('Studio', [project('own', 'notes', 'danareyes/notes'), project('misc', 'projects')], threads)], board });
    expect(inside(of([thread('own', 'Sort them')]), 'Shop').tasks).toEqual(['CHK-1', 'RET-1']);
    expect(inside(of([thread('misc', 'Shop', { made: 20, pinned: true })]), 'Shop')).toMatchObject({ threads: 1, tasks: ['CHK-1', 'RET-1'] });
  });

  it('are one where the person works for one account only, though no branch names a task yet', () => {
    const given = facts({
      machines: [machine('Studio', [project('pa', 'patient-app', 'northwind/patient-app'), project('own', 'notes', 'danareyes/notes')], [thread('pa', 'Fix the login', { made: 9 }), thread('own', 'Sort them', { made: 9 })])],
      board: [row('linear:linearProjects', 'Patient app', 'Engineering', [['ENG-1', 'Sign in with a code']])],
    });
    expect(inside(given, 'Patient app')).toMatchObject({ tasks: ['ENG-1'], places: ['Patient app', 'northwind/patient-app'] });
  });

  it('say where one is that only a tracker has, when nobody can be named for it', () => {
    expect(list(scattered()).Personal).toContain('Rota in Plane');
    expect(inside(scattered(), 'Rota in Plane').tasks).toEqual(['ROT-1', 'ROT-2']);
  });
});

describe('groups', () => {
  /** Two clients, and a folder that the person called after a product of the one. */
  const products = (more: Partial<Parameters<typeof thread>[2]> = {}, board: WorkFacts['board'] = []) => facts({
    machines: [machine('Studio', [
      project('app', 'app', 'fabrikam-labs/app'), project('wiki', 'wiki', 'fabrikam-labs/wiki'), project('tools', 'Doorman'), project('shop', 'shop', 'contoso/shop'),
    ], [
      thread('app', 'Fabrikam: Booking', { made: 20 }), thread('wiki', 'Fabrikam: Wiki', { made: 20 }), thread('shop', 'Lamps', { made: 20, pinned: true }),
      ...['Bells', 'Locks', 'Hinges'].map((name, i) => thread('tools', name, { made: 20, pinned: true, issues: [`DO-${i + 1}`], ...more })),
      thread('app', 'Fix the menu', { by: 'agent', moved: 1, issues: ['DO-1', 'DO-2', 'DO-3'], pulls: [['fabrikam-labs/app', 3, 'DO-1 A step', 'fix/do-1'], ['fabrikam-labs/app', 4, 'DO-2 A step', 'fix/do-2'], ['fabrikam-labs/app', 5, 'DO-3 A step', 'fix/do-3']] }),
    ])],
    board: [row('plane:planeProjects', 'Doors', null, [['DO-1', 'Ring'], ['DO-2', 'Lock'], ['DO-3', 'Oil']]), ...board],
  });

  /** Repositories in which only agents work. */
  const quiet = (...names: string[]) => names.map((name) => ({ project: project(name, name.split('/').at(-1)!, name), thread: thread(name, 'Look at it', { by: 'agent', moved: 1, pulls: [[name, 4, 'A small step']] }) }));
  /** The groups of somebody with these repositories beside others where only agents work, and with a shop for another client. */
  const groupsOf = (repositories: Record<string, string>, threads: Parameters<typeof machine>[2], silent: string[] = [], more: Partial<WorkFacts> = {}) => list(facts({
    machines: [machine('Studio', [...Object.entries(repositories).map(([id, name]) => project(id, name.split('/').at(-1)!, name.includes('/') ? name : undefined)), project('shop', 'shop', 'contoso/shop'), ...quiet(...silent).map((one) => one.project)],
      [...threads, thread('shop', 'Lamps', { made: 20, pinned: true }), ...quiet(...silent).map((one) => one.thread)])], ...more,
  }));
  const titled = (place: string, ...titles: string[]) => titles.map((title) => thread(place, title, { made: 20 }));

  it('are one for all that one client has, whatever a folder of it is called', () => {
    expect(list(products())).toEqual({ Fabrikam: ['Bells', 'Booking', 'Hinges', 'Locks', 'Wiki'], Personal: ['Lamps'] });
  });

  it('are those that folders make as long as the person has one client only', () => {
    const { machines: [studio], ...rest } = products();
    const one = (...threads: typeof studio.threads) => ({ ...rest, machines: [{ ...studio, projects: [...studio.projects, project('misc', 'projects')], threads: [...studio.threads.filter(({ projectId }) => projectId !== 'shop'), ...threads] }] });
    expect(list(one())).toEqual({ Doorman: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Wiki'] });
    // A word before one private title is no second client.
    expect(list(one(thread('misc', 'Kitchen: Tiles', { made: 20 })))).toEqual({ Doorman: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Wiki'], Personal: ['Kitchen tiles'] });
  });

  /** Three branches that name tasks of a tracker, so that it is surely of whoever has the repository. */
  const steps = (repository: string) => [1, 2, 3].map((one): [string, number, string, string] => [repository, one, `DO-${one} A step`, `fix/do-${one}`]);
  const doors = row('plane:planeProjects', 'Doors', null, [['DO-1', 'Ring'], ['DO-2', 'Lock'], ['DO-3', 'Oil']]);

  it('have what a client has without a group, also when the person has no other one', () => {
    const [app, site] = ['fabrikam-labs/app', 'fabrikam-labs/site'];
    expect(list(facts({ machines: [machine('Studio', [project('app', 'app', app), project('site', 'site', site)], [
      thread('app', 'Booking', { made: 20, pinned: true }), thread('app', 'Fix the menu', { by: 'agent', moved: 1, pulls: steps(app) }), thread('site', 'Look at it', { by: 'agent', moved: 1, pulls: [[site, 4, 'A small step']] }),
    ])], board: [doors] }))).toEqual({ 'Fabrikam labs': ['Booking', 'Doors', 'Site'] });
  });

  it('stay as the person made them, also for a part of what a client has', () => {
    expect(list(products({ group: 'Autumn' }))).toEqual({ Autumn: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Wiki'], Personal: ['Lamps'] });
    // So does the group that whoever keeps the tracker has over its projects.
    expect(list(products({}, ['Gates', 'Fences', 'Posts'].map((title, i) => row('plane:planeProjects', title, 'Outside', [[`OUT-${i}`, 'Paint it']])))))
      .toEqual({ Fabrikam: ['Bells', 'Booking', 'Hinges', 'Locks', 'Wiki'], Outside: ['Fences', 'Gates', 'Posts'], Personal: ['Lamps'] });
  });

  it('have what a client has, and never leave it with the person\'s own, when the group that somebody filed it in is too small for the list', () => {
    expect(list(products({}, ['Gates', 'Fences'].map((title, i) => row('plane:planeProjects', title, 'Outside', [[`OUT-${i}`, 'Paint it']])))))
      .toEqual({ Fabrikam: ['Bells', 'Booking', 'Fences', 'Gates', 'Hinges', 'Locks', 'Wiki'], Personal: ['Lamps'] });
    // A group that has most of their work is theirs too, whatever it is called, unless it only says when.
    const most = (group: string) => groupsOf({ app: 'fabrikam-labs/app' }, ['Bells', 'Locks'].map((name) => thread('app', name, { made: 20, group })), ['fabrikam-labs/site']);
    expect(most('Autumn')).toEqual({ Autumn: ['Bells', 'Locks', 'Site'], Personal: ['Lamps'] });
    expect(most('In progress')).toEqual({ 'In progress': ['Bells', 'Locks'], Personal: ['Lamps', 'Site'] });
  });

  /** A client with a short name, whose tracker has these projects too. */
  const short = (...board: WorkFacts['board']) => groupsOf({ app: 'fab-care/app' }, [...titled('app', 'Fab: Booking', 'Fab: Wiki'), thread('app', 'Fix the menu', { by: 'agent', moved: 1, pulls: steps('fab-care/app') })], [], { board: [doors, ...board] });

  it.each(['Fab OS', 'Engine room', null])('have a project that is only called like the client by the rest of its name, whatever stands over it: %s', (over) => {
    expect(short(row('plane:planeProjects', 'Fab Command Centre', over, [['CC-1', 'Ring twice'], ['CC-2', 'Paint it']]))).toEqual({ Fab: ['Booking', 'Command Centre', 'Doors', 'Wiki'], Personal: ['Lamps'] });
  });

  it('are one with the group of the tracker that is called like the client', () => {
    expect(short(...['Gates', 'Fences', 'Posts'].map((title, i) => row('plane:planeProjects', title, 'Fab OS', [[`OUT-${i}`, 'Paint it']])))).toEqual({ Fab: ['Booking', 'Doors', 'Fences', 'Gates', 'Posts', 'Wiki'], Personal: ['Lamps'] });
  });

  it('have the loose threads of a client too, wherever its work stands', () => {
    const given = facts({ machines: [machine('Studio', [project('app', 'app', 'fl-care/app'), project('wiki', 'wiki', 'fl-care/wiki'), project('all', 'fl-care', 'fl-care/fl-care'), project('shop', 'shop', 'contoso/shop')], [
      ...titled('app', 'Fabrikam: Booking'), ...titled('wiki', 'Fabrikam: Wiki'), thread('all', 'Why is it so slow?', { id: 'loose' }), thread('all', 'Fl care HQ', { id: 'main' }), thread('shop', 'Lamps', { made: 20, pinned: true }),
    ])] });
    const { groups, homes } = sortByRules(given);
    expect(groups.find(({ name }) => name === 'Fabrikam')!.threads.sort()).toEqual(['Studio:loose', 'Studio:main']);
    expect(homes.get('repository:github.com/fl-care/fl-care')).toBe('found:fabrikam');
  });

  it('are called as the person calls the client, also when the account has another name', () => {
    expect(groupsOf({ app: 'fl-care/app', wiki: 'fl-care/wiki' }, [...titled('app', 'Fabrikam: Booking'), ...titled('wiki', 'Fabrikam: Wiki')], ['fl-care/doors', 'fl-care/keys', 'fl-care/site']))
      .toEqual({ Fabrikam: ['Booking', 'Doors', 'Keys', 'Site', 'Wiki'], Personal: ['Lamps'] });
  });

  it('are called like the client, and not like a part of what they have, whichever thread comes first', () => {
    const titles = ['Fabrikam mobile: Login', 'Fabrikam mobile: Sounds', 'FABRIKAM: Wiki', 'FABRIKAM: Photos', 'Fabrikam: Booking', 'Fabrikam: Menu', 'Fabrikam: Billing'];
    for (const all of [titles, [...titles].reverse(), titles.slice(0, 2)]) expect(Object.keys(groupsOf({ app: 'fabrikam/app' }, titled('app', ...all))).sort()).toEqual(['Fabrikam', 'Personal']);
  });

  it('have what nobody filed in the one called like the client, however many titles begin with a product of theirs', () => {
    const parts = ['Bells', 'Locks', 'Hinges', 'Frames', 'Handles', 'Keys'];
    expect(groupsOf({ app: 'fabrikam-labs/app', wiki: 'fabrikam-labs/wiki' }, [...titled('app', ...parts.map((name) => `Doorman: ${name}`)), ...titled('wiki', 'Fabrikam: Wiki', 'Fabrikam: Photos')], ['fabrikam-labs/site', 'fabrikam-labs/doorman-prices']))
      .toEqual({ Doorman: [...parts, 'Prices'].sort(), Fabrikam: ['Photos', 'Site', 'Wiki'], Personal: ['Lamps'] });
  });

  it('are no group for all of two clients because both have titles that begin with one word', () => {
    expect(groupsOf({ c: 'contoso/app', f: 'fabrikam/app' }, [...titled('c', 'Migration: Orders', 'Migration: Users'), ...titled('f', 'Migration: Menu', 'Migration: Photos')], ['contoso/chairs', 'contoso/tables', 'fabrikam/doors', 'fabrikam/locks', 'fabrikam/keys']))
      .toEqual({ Contoso: ['Chairs', 'Lamps', 'Tables'], Fabrikam: ['Doors', 'Keys', 'Locks'], Migration: ['Menu', 'Orders', 'Photos', 'Users'] });
  });

  it('that the person made in T3 take in nothing else of the client, unless they are called like the client', () => {
    const filed = (group: string) => groupsOf({ app: 'fabrikam-labs/app' }, ['Bells', 'Locks'].map((name) => thread('app', name, { made: 20, group })), ['fabrikam-labs/doors', 'fabrikam-labs/keys', 'fabrikam-labs/site']);
    expect(filed('Autumn')).toEqual({ Autumn: ['Bells', 'Locks'], 'Fabrikam labs': ['Doors', 'Keys', 'Site'], Personal: ['Lamps'] });
    expect(filed('Fabrikam')).toEqual({ Fabrikam: ['Bells', 'Doors', 'Keys', 'Locks', 'Site'], Personal: ['Lamps'] });
  });

  it('are none that the person\'s own work has in common, as long as nobody knows their account', () => {
    const me = { names: ['Dana Reyes'], logins: [], isUnsure: true };
    const silent = ['dr-builds/doors', 'dr-builds/keys', 'dr-builds/site'];
    expect(groupsOf({ app: 'dr-builds/app' }, titled('app', 'Rocket: Engine', 'Rocket: Fuel'), silent, { me })).toEqual({ Rocket: ['Engine', 'Fuel'], Personal: ['Doors', 'Keys', 'Lamps', 'Site'] });
    expect(groupsOf({ app: 'dr-builds/app' }, ['Bells', 'Locks', 'Paint'].map((name) => thread('app', name, { made: 20, group: 'Hobby' })), silent, { me })).toEqual({ Hobby: ['Bells', 'Locks', 'Paint'], Personal: ['Doors', 'Keys', 'Lamps', 'Site'] });
  });

  it('of the settings file keep what only a name put there', () => {
    expect(groupsOf({ app: 'fabrikam-labs/app' }, titled('app', 'Fabrikam: Booking', 'Fabrikam: Wiki'), ['fabrikam-labs/launch-site'], { ownWorkspaces: true, workspaces: [workspace('launch', 'Launch'), workspace('home', 'Home', { fallback: true })] }))
      .toEqual({ Fabrikam: ['Booking', 'Wiki'], Home: ['Lamps'], Launch: ['Site'] });
  });

  it('are those of the settings file where it names them', () => {
    const { groups } = sortByRules(settled());
    expect(groups.map(({ key, configured }) => [key, configured])).toEqual([['clinic', 'clinic'], ['agency', 'agency'], ['home', 'home']]);
    expect(list(settled())).toEqual({ Clinic: ['Billing', 'Booking', 'Doctor notes', 'Patient records'], Agency: ['Launch'], Home: ['House repairs'] });
  });

  it('share a team of the tracker by what its tasks say and what the threads name', () => {
    expect(inside(settled(), 'Patient records')).toMatchObject({ tasks: ['CL-1', 'CL-2'], threads: 5 });
    expect(inside(settled(), 'Billing').tasks).toEqual(['CL-3', 'CL-4']);
    expect(inside(settled(), 'Booking').tasks).toEqual(['CL-5', 'CL-6']);
    expect(inside(settled(), 'Doctor notes').tasks).toEqual(['CL-7']);
    expect(inside(settled(), 'Clinic').tasks).toEqual(['CL-8']);
    expect(inside(settled(), 'Launch')).toMatchObject({ tasks: ['LA-1', 'LS-1', 'LP-1'], places: ['Launch', 'Launch - Site', 'Launch - Press', 'agency/launch-site', 'projects'] });
  });

  it('keep what the person filed on the board under another one', () => {
    const [team, ...others] = settled().board;
    const moved = others.map((one) => ({ ...one, contextId: 'home' }));
    expect(list({ ...settled(), machines: [], board: [team, ...moved] })).toEqual({ Clinic: ['Patient records'], Home: ['Launch'] });
  });

  it('come from the starts that titles share, and keep apart what two clients call the same', () => {
    const clients = facts({
      machines: [machine('Studio', [project('a', 'acme-website', 'studio-dana/acme-website'), project('b', 'globex-website', 'studio-dana/globex-website'), project('n', 'Notes')], [
        thread('a', 'Acme - Website', { made: 20 }), thread('b', 'Globex - Website', { made: 12 }), thread('n', 'Acme - Newsletter', { made: 8 }), thread('n', 'Globex - Ads', { made: 6 }),
        thread('n', 'Globex HQ', { made: 40, pinned: true }),
      ])],
    });
    expect(list(clients)).toEqual({ Acme: ['Newsletter', 'Website'], Globex: ['Ads', 'Website'] });
    expect(inside(clients, 'Website', 'Acme').places).toEqual(['studio-dana/acme-website']);
    expect(inside(clients, 'Website', 'Globex').places).toEqual(['studio-dana/globex-website']);
  });

  it('come from the groups that the person made in T3', () => {
    expect(list(facts({
      machines: [machine('Studio', [project('a', 'monorepo', 'fabrikam/monorepo'), project('b', 'side', 'danareyes/side')], [
        thread('a', 'Loyalty points', { group: 'Fabrikam' }), thread('a', 'Gift cards', { group: 'Fabrikam' }), thread('b', 'Podcast', { group: 'Hobby' }), thread('b', 'Synth build', { group: 'Hobby' }),
      ])],
    }))).toEqual({ Fabrikam: ['Gift cards', 'Loyalty points'], Hobby: ['Podcast', 'Synth build'] });
  });

  it('leave a thread with its repository when the area it names is no group of the list', () => {
    const { groups } = sortByRules(facts({
      ownWorkspaces: true,
      workspaces: [workspace('acme', 'Acme', { githubOrgs: ['acme'], fallback: true }), workspace('home', 'Personal', { isolated: true })],
      machines: [machine('Studio', [project('a', 'platform', 'acme/platform')], [
        thread('a', 'Acme: Billing'), thread('a', 'Acme: Returns'), thread('a', 'Zebra: fix the list'), thread('a', 'Zebra: fix the form'),
      ])],
    }));
    expect(groups.map(({ name, threads }) => [name, threads.length])).toEqual([['Acme', 2], ['Personal', 0]]);
  });

  it('keep a thread whose title names them out of the work of another group', () => {
    const { groups } = sortByRules(facts({
      ownWorkspaces: true,
      workspaces: [workspace('abc', 'ABC', { isolated: true }), workspace('forms', 'Forms', { threadTitlePatterns: ['consent'] }), workspace('globex', 'Globex', { githubOrgs: ['globex'], fallback: true })],
      machines: [machine('Studio', [project('b', 'billing-service', 'globex/billing-service')], [
        thread('b', 'Globex: Invoices', { made: 30 }), thread('b', 'ABC: fix the consent text', { made: 1 }), thread('b', 'Print the consent once', { made: 1 }),
      ])],
    }));
    expect(groups.map(({ name, threads }) => [name, threads.length])).toEqual([['ABC', 1], ['Forms', 1], ['Globex', 0]]);
  });

  it('keep the tasks that the person filed in a group of T3', () => {
    const { groups } = sortByRules(facts({
      machines: [machine('Studio', [project('a', 'projects')], [thread('a', 'Fix the synth', { group: 'Hobby', made: 1 }), thread('a', 'Order the cables', { group: 'Hobby', made: 1 })])],
    }));
    expect(groups.find(({ name }) => name === 'Hobby')?.threads).toHaveLength(2);
  });

  it('are none when one title alone speaks of an area', () => {
    expect(list(facts({
      machines: [machine('Studio', [project('a', 'projects')], [thread('a', 'Kitchen: tiles'), thread('a', 'Launch: Orbit'), thread('a', 'Website: fix the footer')])],
    }))).toEqual({ Work: ['Kitchen tiles', 'Orbit', 'Website'] });
  });

  it('leave a folder whole when taking one client row out would drop the others into Personal', () => {
    const given = facts({
      machines: [machine('Studio', [project('app', 'app', 'fabrikam-labs/app'), project('wiki', 'wiki', 'fabrikam-labs/wiki'), project('tools', 'Doorman'), project('shop', 'shop', 'contoso/shop')], [
        ...titled('app', 'Fabrikam: Booking'), ...titled('wiki', 'Fabrikam: Wiki'), thread('shop', 'Lamps', { made: 20, pinned: true }),
        thread('tools', 'Bells', { made: 20, pinned: true, issues: ['DO-1'] }), thread('tools', 'Hinges', { made: 20, pinned: true }), thread('tools', 'Locks', { made: 20, pinned: true }),
        thread('app', 'Fix the menu', { by: 'agent', moved: 1, pulls: steps('fabrikam-labs/app') }),
      ])],
      board: [doors],
    });
    expect(list(given)).toEqual({ Doorman: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Wiki'], Personal: ['Lamps'] });
  });

  it('keep two moved rows of one name apart and say their product in the name', () => {
    const given = facts({
      machines: [machine('Studio', [project('app', 'app', 'fabrikam-labs/app'), project('wiki', 'wiki', 'fabrikam-labs/wiki'), project('shop', 'shop', 'contoso/shop')], [
        ...titled('app', 'Fabrikam: Booking'), ...titled('wiki', 'Fabrikam: Wiki'), thread('shop', 'Lamps', { made: 20, pinned: true }),
        thread('app', 'Fix the menu', { by: 'agent', moved: 1, pulls: steps('fabrikam-labs/app') }),
      ])],
      board: [
        doors,
        row('plane:planeProjects', 'Doorman - Website', null, [['DW-1', 'New header']]),
        row('plane:planeProjects', 'Doorman - Bells', null, [['DB-1', 'Louder chime']]),
        row('plane:planeProjects', 'Till - Website', null, [['TW-1', 'Price page']]),
        row('plane:planeProjects', 'Till - Receipts', null, [['TR-1', 'Print PDF']]),
      ],
    });
    expect(list(given).Fabrikam.filter((name) => /website/i.test(name)).sort()).toEqual(['Doorman website', 'Till website']);
  });

  it('do not let a product in one repository take over the other repositories of the account', () => {
    expect(groupsOf({ app: 'fl-care/app' }, titled('app', 'Doorman: Bells', 'Doorman: Locks'), ['fl-care/doors', 'fl-care/keys', 'fl-care/site']))
      .toEqual({ Doorman: ['Bells', 'Locks'], 'Fl care': ['Doors', 'Keys', 'Site'], Personal: ['Lamps'] });
  });

  it('keep folder groups with one client while the login is unknown or the client has a second account', () => {
    const { machines: [studio], ...rest } = products();
    const withoutContoso = (extraProjects: typeof studio.projects, extraThreads: typeof studio.threads, more: Partial<WorkFacts> = {}) => ({
      ...rest, ...more, machines: [{ ...studio, projects: [...studio.projects.filter(({ id }) => id !== 'shop'), ...extraProjects], threads: [...studio.threads.filter(({ projectId }) => projectId !== 'shop'), ...extraThreads] }],
    });
    // Unknown login: another repository can be the person's own, so there is only one client.
    expect(list(withoutContoso([project('notes', 'notes', 'dr-builds/notes')], [thread('notes', 'Notes', { made: 20, pinned: true })], { me: { names: [], logins: [], isUnsure: true } })))
      .toEqual({ Doorman: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Wiki'], Personal: ['Notes'] });
    // A second account of the same client is no second client.
    expect(list(withoutContoso([project('site', 'site', 'fabrikam/site')], [thread('site', 'Site', { made: 20, pinned: true })])))
      .toEqual({ Doorman: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Site', 'Wiki'] });
  });

  it('keep a client\'s row out of Personal when only one title begins with another word', () => {
    expect(groupsOf({ app: 'fabrikam-labs/app', wiki: 'fabrikam-labs/wiki' }, [...titled('app', 'Fabrikam: Booking', 'Kitchen: Tiles'), ...titled('wiki', 'Fabrikam: Wiki')]))
      .toEqual({ Fabrikam: ['Booking', 'Kitchen tiles', 'Wiki'], Personal: ['Lamps'] });
  });

  it('file loose threads and places of a client with their group also without a sure row for that account', () => {
    const given = facts({
      machines: [machine('Studio', [project('app', 'app', 'fl-care/app'), project('wiki', 'wiki', 'fl-care/wiki'), project('all', 'fl-care', 'fl-care/fl-care'), project('shop', 'shop', 'contoso/shop')], [
        thread('app', 'Fabrikam: Booking', { made: 20, issues: ['BK-1'] }), thread('wiki', 'Fabrikam: Wiki', { made: 20, issues: ['WK-1'] }),
        thread('all', 'Why is it so slow?', { id: 'loose' }), thread('shop', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [row('plane:planeProjects', 'Booking', null, [['BK-1', 'Book it']]), row('plane:planeProjects', 'Wiki', null, [['WK-1', 'Write it']])],
    });
    const { groups, homes } = sortByRules(given);
    const fabrikam = groups.find(({ name }) => name === 'Fabrikam')!;
    expect(fabrikam.threads).toEqual(['Studio:loose']);
    expect(homes.get('repository:github.com/fl-care/fl-care')).toBe(fabrikam.key);
  });

  it('keep a loose thread of a client out of Personal in a folder whose only row is private', () => {
    const given = facts({
      machines: [machine('Studio', [project('app', 'app', 'fabrikam-labs/app'), project('wiki', 'wiki', 'fabrikam-labs/wiki'), project('misc', 'projects'), project('shop', 'shop', 'contoso/shop')], [
        ...titled('app', 'Fabrikam: Booking'), ...titled('wiki', 'Fabrikam: Wiki'), thread('shop', 'Lamps', { made: 20, pinned: true }),
        thread('misc', 'Lisbon trip', { made: 20, pinned: true }), thread('misc', 'Why is it so slow?', { id: 'slow', issues: ['OLD-1'] }),
        thread('app', 'Fix the menu', { by: 'agent', moved: 1, pulls: steps('fabrikam-labs/app') }),
      ])],
      board: [doors, row('plane:planeProjects', 'Old doors', null, [['OLD-1', 'Oil it', { state: 'completed', moved: 40 }]])],
    });
    const { groups } = sortByRules(given);
    expect(groups.find(({ name }) => name === 'Fabrikam')!.threads).toEqual(['Studio:slow']);
  });

  it('bring what nobody can be named for along when a tracker\'s group is called like the client, and respect borders', () => {
    expect(short(
      ...['Gates', 'Fences'].map((title, i) => row('plane:planeProjects', title, 'Fab OS', [[`OUT-${i}`, 'Paint it']])),
      row('linear:linearProjects', 'Fence posts', 'Fab OS', [['FP-1', 'Cut them']]),
    )).toEqual({ Fab: ['Booking', 'Doors', 'Fence posts', 'Fences', 'Gates', 'Wiki'], Personal: ['Lamps'] });

    // A border keeps a piece with a place from another group out of an isolated client group.
    const bordered = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('fab', 'Fab', { isolated: true }), workspace('shared', 'Shared', { githubRepos: ['danareyes/shared'] }), workspace('home', 'Home', { fallback: true }),
      ],
      machines: [machine('Studio', [project('app', 'app', 'fab-care/app'), project('wiki', 'wiki', 'fab-care/wiki'), project('sh', 'shared', 'danareyes/shared')], [
        ...titled('app', 'Fab: Booking'), ...titled('wiki', 'Fab: Wiki'), thread('sh', 'Fab OS: Gates', { made: 20, pinned: true }),
        thread('app', 'Fix the menu', { by: 'agent', moved: 1, pulls: steps('fab-care/app') }),
      ])],
      board: [doors, ...['Gates', 'Fences', 'Posts'].map((title, i) => row('plane:planeProjects', title, 'Fab OS', [[`OUT-${i}`, 'Paint it']]))],
    });
    expect(inside(bordered, 'Fab OS gates').places).toContain('danareyes/shared');
    expect(list(bordered).Shared).toEqual(['Fab OS gates']);
    expect(list(bordered).Fab).not.toContain('Gates');
  });

  it('need more than half of an owner\'s rows and a known login to take an unlabelled group for theirs', () => {
    const withGroup = (threads: Parameters<typeof machine>[2], silent: string[], more: Partial<WorkFacts> = {}) =>
      groupsOf({ app: 'fabrikam-labs/app' }, threads, silent, more);
    // 2 of 4 in Autumn is half, not more than half, so Keys and Site stay in Personal.
    expect(withGroup(['Bells', 'Locks'].map((name) => thread('app', name, { made: 20, group: 'Autumn' })), ['fabrikam-labs/keys', 'fabrikam-labs/site']))
      .toEqual({ Autumn: ['Bells', 'Locks'], Personal: ['Keys', 'Lamps', 'Site'] });
    // 3 of 5 is more than half, so Keys and Site join Autumn.
    expect(withGroup(['Bells', 'Locks', 'Hinges'].map((name) => thread('app', name, { made: 20, group: 'Autumn' })), ['fabrikam-labs/keys', 'fabrikam-labs/site']))
      .toEqual({ Autumn: ['Bells', 'Hinges', 'Keys', 'Locks', 'Site'], Personal: ['Lamps'] });
    // Even 3 of 4 does not move Site while nobody knows the person's login.
    expect(withGroup(['Bells', 'Locks', 'Keys'].map((name) => thread('app', name, { made: 20, group: 'Hobby' })), ['fabrikam-labs/site'], { me: { names: ['Dana Reyes'], logins: [], isUnsure: true } }))
      .toEqual({ Hobby: ['Bells', 'Keys', 'Locks'], Personal: ['Lamps', 'Site'] });
  });

  it('never repeat their group in a name, and let two groups each have a Website', () => {
    const given = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('launch', 'Acme: Launch', { threadTitlePatterns: ['^launch:'], githubRepos: ['danareyes/a', 'danareyes/b'], linearTeams: ['Launch'] }),
        workspace('other', 'Fabrikam', { githubOrgs: ['fabrikam-labs'] }),
        workspace('home', 'Home', { fallback: true }),
      ],
      machines: [machine('Studio', [
        project('a', 'a', 'danareyes/a'), project('b', 'b', 'danareyes/b'), project('fw', 'website', 'fabrikam-labs/website'), project('cw', 'website', 'contoso/website'),
      ], [
        thread('a', 'Launch: Security', { made: 20 }), thread('b', 'Acme: Launch website', { made: 20 }),
        thread('fw', 'Fabrikam: Website', { made: 20 }), thread('cw', 'Fix the footer', { made: 20 }),
      ])],
      board: [row('linear:linearTeams', 'Launch', null, [['LA-1', 'Security: audit']], 'launch')],
    });
    expect(list(given)).toEqual({ 'Acme: Launch': ['Security', 'Website'], Fabrikam: ['Website'], Home: ['Contoso website'] });
  });

  it('keep a hidden client group listed when it shrinks below its size threshold', () => {
    const given = facts({
      hidden: new Set(['found:fabrikam-lab']),
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('misc', 'projects'), project('s', 'shop', 'contoso/shop'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        thread('a', 'Fix it', { by: 'agent', moved: 1, pulls: steps('fabrikam-labs/app') }),
        thread('misc', 'Why is this slow?', { id: 'loose', made: 1, issues: ['OLD-1'] }),
        thread('s', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [doors, row('plane:planeProjects', 'Old doors', null, [['OLD-1', 'Oil it', { state: 'completed', moved: 40 }]])],
    });
    const sorted = sortByRules(given);
    // Only 2 rows in Fabrikam labs (< 3 threshold for !said), yet hidden keeps it listed and keeps its loose thread out of Personal.
    expect(list(given)).toEqual({ 'Fabrikam labs': ['Booking', 'Doors'], Personal: ['Lamps'] });
    const fab = sorted.groups.find(({ key }) => key === 'found:fabrikam-lab')!;
    expect(fab.threads).toEqual(['Studio:loose']);

    // Even once the hidden client's last row finishes (0 rows left), its loose thread and repo home stay in its hidden group.
    const finished = (hidden: Set<string>) => facts({
      hidden,
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('misc', 'projects'), project('s', 'shop', 'contoso/shop'), project('w', 'site', 'contoso/site'),
      ], [
        thread('a', 'Booking', { made: 20, moved: 1, settled: true }),
        thread('a', 'Fix it', { by: 'agent', moved: 20, settled: true, merged: [['fabrikam-labs/app', 1, 'DO-1 Ring', 'fix/do-1'], ['fabrikam-labs/app', 2, 'DO-2 Lock', 'fix/do-2'], ['fabrikam-labs/app', 3, 'DO-3 Oil', 'fix/do-3']] }),
        thread('misc', 'Why is this slow?', { id: 'loose', made: 1, issues: ['OLD-1'] }),
        ...titled('s', 'Contoso: Shop'), ...titled('w', 'Contoso: Site'),
      ])],
      board: [
        row('plane:planeProjects', 'Doors', null, [['DO-1', 'Ring', { state: 'completed', moved: 40 }], ['DO-2', 'Lock', { state: 'completed', moved: 40 }], ['DO-3', 'Oil', { state: 'completed', moved: 40 }]]),
        row('plane:planeProjects', 'Old doors', null, [['OLD-1', 'Oil it', { state: 'completed', moved: 40 }]]),
      ],
    });
    const sortedHidden = sortByRules(finished(new Set(['found:fabrikam-lab'])));
    expect(sortedHidden.groups.find(({ key }) => key === 'found:fabrikam-lab')!.threads).toEqual(['Studio:loose']);
    expect(sortedHidden.groups.find(({ name }) => name === 'Personal')?.threads ?? []).toEqual([]);
    expect(sortedHidden.homes.get('repository:github.com/fabrikam-labs/app')).toBe('found:fabrikam-lab');
    // With nothing hidden, no empty Fabrikam group is created and Contoso stays intact.
    const sortedVisible = sortByRules(finished(new Set()));
    expect(sortedVisible.groups.find(({ key }) => key === 'found:fabrikam-lab')).toBeUndefined();
    expect(sortedVisible.groups.find(({ name }) => name === 'Personal')!.threads).toEqual(['Studio:loose']);
    expect(list(finished(new Set()))).toEqual({ Contoso: ['Shop', 'Site'] });
  });

  it('keep a loose thread of one client out of another client\'s row in a shared folder or personal repo', () => {
    for (const [hidden, place] of [[new Set<string>(), project('misc', 'projects')], [new Set(['found:fabrikam-lab']), project('home', 'home', 'danareyes/home')]] as const) {
      const given = facts({
        hidden,
        machines: [machine('Studio', [
          project('a', 'app', 'fabrikam-labs/app'), project('b', 'wiki', 'fabrikam-labs/wiki'),
          project('c', 'shop', 'contoso/shop'), place,
        ], [
          ...titled('a', 'Fabrikam: Booking'), ...titled('b', 'Fabrikam: Wiki'),
          ...titled('c', 'Contoso: Shop'), thread(place.id, 'Contoso: Menu', { made: 20 }),
          thread('a', 'Fix the menu', { by: 'agent', moved: 1, pulls: steps('fabrikam-labs/app') }),
          thread(place.id, 'Why is this slow?', { id: 'fab-loose', made: 1, issues: ['OLD-1'] }),
        ])],
        board: [doors, row('plane:planeProjects', 'Old doors', null, [['OLD-1', 'Oil it', { state: 'completed', moved: 40 }]])],
      });
      const sorted = sortByRules(given);
      expect(sorted.groups.find(({ name }) => name === 'Fabrikam')!.threads).toEqual(['Studio:fab-loose']);
      expect(sorted.groups.find(({ name }) => name === 'Contoso')!.threads).toEqual([]);
    }

    // Even when Fabrikam has no group in the list (only one row in Personal), its loose thread in projects goes to Personal, never Contoso.
    const noGroup = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        ...titled('c', 'Contoso: Shop'), thread('misc', 'Contoso: Menu', { made: 20 }),
        thread('misc', 'Why is this slow?', { id: 'fab-loose', made: 1, pulls: [['fabrikam-labs/app', 1, 'Speed up']] }),
        thread('misc', 'Check the notes', { id: 'plain-loose', made: 1 }),
      ])],
    });
    const sortedNoGroup = sortByRules(noGroup);
    expect(list(noGroup)).toEqual({ Contoso: ['Menu', 'Shop'], Personal: ['Booking'] });
    expect(sortedNoGroup.groups.find(({ name }) => name === 'Personal')!.threads).toEqual(['Studio:fab-loose']);
    expect(sortedNoGroup.groups.find(({ name }) => name === 'Contoso')!.threads).toEqual(['Studio:plain-loose']);

    // Keep worked when that group is from the settings file, made by the person, or already holds a row of the thread's owner.
    const sharedSettings = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('clients', 'Clients', { githubOrgs: ['contoso', 'fabrikam-labs'], threadTitlePatterns: ['^menu'] }),
        workspace('home', 'Personal', { fallback: true }),
      ],
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        thread('c', 'Shop', { made: 20 }),
        thread('misc', 'Menu', { made: 20, pulls: [['contoso/shop', 1, 'Menu layout']] }),
        thread('misc', 'Why is this slow?', { id: 'fab-loose', made: 1, pulls: [['fabrikam-labs/app', 1, 'Speed up']] }),
      ])],
    });
    expect(sortByRules(sharedSettings).groups.find(({ name }) => name === 'Clients')!.threads).toEqual(['Studio:fab-loose']);

    const personMade = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        thread('c', 'Shop', { made: 20, group: 'Agency' }),
        thread('misc', 'Menu', { made: 20, group: 'Agency', pulls: [['contoso/shop', 1, 'Menu layout']] }),
        thread('misc', 'Why is this slow?', { id: 'fab-loose', made: 1, pulls: [['fabrikam-labs/app', 1, 'Speed up']] }),
      ])],
    });
    expect(sortByRules(personMade).groups.find(({ name }) => name === 'Agency')!.threads).toEqual(['Studio:fab-loose']);

    // Even when Fabrikam also has its own listed group, the loose thread stays in person-made Agency.
    const personMadeWithFabrikam = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('w', 'wiki', 'fabrikam-labs/wiki'), project('b', 'billing', 'fabrikam-labs/billing'),
        project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        thread('w', 'Fabrikam: Wiki', { made: 20 }),
        thread('b', 'Fabrikam: Billing', { made: 20 }),
        thread('c', 'Shop', { made: 20, group: 'Agency' }),
        thread('misc', 'Menu', { made: 20, group: 'Agency', pulls: [['contoso/shop', 1, 'Menu layout']] }),
        thread('misc', 'Why is this slow?', { id: 'fab-loose', made: 1, pulls: [['fabrikam-labs/app', 1, 'Speed up']] }),
      ])],
    });
    const outMade = sortByRules(personMadeWithFabrikam);
    expect(outMade.groups.some(({ name }) => name === 'Fabrikam')).toBe(true);
    expect(outMade.groups.find(({ name }) => name === 'Agency')!.threads).toEqual(['Studio:fab-loose']);
    expect(outMade.groups.find(({ name }) => name === 'Fabrikam')!.threads).toEqual([]);

    // When the folder holds only Contoso's row in settings group "Contoso" and Fabrikam has its own group, Fabrikam's loose thread goes to Fabrikam.
    const otherClientSettings = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('contoso', 'Contoso', { githubOrgs: ['contoso'], threadTitlePatterns: ['^menu'] }),
        workspace('fabrikam', 'Fabrikam', { githubOrgs: ['fabrikam-labs'] }),
        workspace('home', 'Personal', { fallback: true }),
      ],
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        thread('c', 'Shop', { made: 20 }),
        thread('misc', 'Menu', { made: 20, pulls: [['contoso/shop', 1, 'Menu layout']] }),
        thread('misc', 'Why is this slow?', { id: 'fab-loose', made: 1, pulls: [['fabrikam-labs/app', 1, 'Speed up']] }),
      ])],
    });
    const outOther = sortByRules(otherClientSettings);
    expect(outOther.groups.find(({ name }) => name === 'Fabrikam')!.threads).toEqual(['Studio:fab-loose']);
    expect(outOther.groups.find(({ name }) => name === 'Contoso')!.threads).toEqual([]);

    // Even when Fabrikam has no group yet, Fabrikam's loose thread in a shared folder does not stay inside another client's settings or T3 group "Contoso".
    const otherClientNoFabGroup = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('contoso', 'Contoso', { githubOrgs: ['contoso'], threadTitlePatterns: ['^menu'] }),
        workspace('home', 'Personal', { fallback: true }),
      ],
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        thread('c', 'Shop', { made: 20 }),
        thread('misc', 'Menu', { made: 20, pulls: [['contoso/shop', 1, 'Menu layout']] }),
        thread('misc', 'Why is this slow?', { id: 'fab-loose', made: 1, pulls: [['fabrikam-labs/app', 1, 'Speed up']] }),
      ])],
    });
    const outNoFab = sortByRules(otherClientNoFabGroup);
    expect(outNoFab.groups.find(({ name }) => name === 'Personal')!.threads).toEqual(['Studio:fab-loose']);
    expect(outNoFab.groups.find(({ name }) => name === 'Contoso')!.threads).toEqual([]);

    const otherClientT3 = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('c', 'shop', 'contoso/shop'), project('misc', 'projects'),
      ], [
        thread('a', 'Booking', { made: 20 }),
        thread('c', 'Shop', { made: 20, group: 'Contoso' }),
        thread('misc', 'Menu', { made: 20, group: 'Contoso', pulls: [['contoso/shop', 1, 'Menu layout']] }),
        thread('misc', 'Why is this slow?', { id: 'fab-loose', made: 1, pulls: [['fabrikam-labs/app', 1, 'Speed up']] }),
      ])],
    });
    const outT3 = sortByRules(otherClientT3);
    expect(outT3.groups.find(({ name }) => name === 'Personal')!.threads).toEqual(['Studio:fab-loose']);
    expect(outT3.groups.find(({ name }) => name === 'Contoso')!.threads).toEqual([]);

    // An unowned private loose thread in a shared folder never follows a moved workstream into a hidden client group.
    const hiddenWorked = facts({
      hidden: new Set(['found:contoso']),
      machines: [machine('Studio', [
        project('c1', 'shop', 'contoso/shop'), project('c2', 'api', 'contoso/api'), project('c3', 'billing', 'contoso/billing'), project('misc', 'projects'),
      ], [
        thread('c1', 'Shop', { made: 20, pulls: [['contoso/shop', 1, 'One'], ['contoso/shop', 2, 'Two'], ['contoso/shop', 3, 'Three']] }),
        thread('c2', 'Api', { made: 20 }),
        thread('c3', 'Billing', { made: 20 }),
        thread('misc', 'Menu', { made: 20, pulls: [['contoso/shop', 4, 'Menu layout']] }),
        thread('misc', 'Why is this slow?', { id: 'priv-loose', made: 1 }),
      ])],
    });
    const outHiddenWorked = sortByRules(hiddenWorked);
    expect(outHiddenWorked.groups.find(({ key }) => key === 'found:contoso')!.threads).toEqual([]);
    expect(outHiddenWorked.groups.find(({ name }) => name === 'Personal')!.threads).toEqual(['Studio:priv-loose']);
  });

  it('keeps a private kind-of-work or status-prefix thread in Personal even when most threads with that prefix belong to a client', () => {
    const given = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'billing', 'fl-care/billing'), project('w', 'wiki', 'fl-care/wiki'), project('misc', 'projects'),
      ], [
        thread('a', 'Launch: Booking', { made: 20 }),
        thread('b', 'Launch: Billing', { made: 20 }),
        thread('w', 'Wiki', { made: 20 }),
        thread('misc', 'Launch: Garden site', { made: 2 }),
      ])],
    });
    expect(list(given)).toEqual({ 'Fl care': ['Billing', 'Booking', 'Wiki'], Personal: ['Garden site'] });
    expect(list({ ...given, hidden: new Set(['found:fl-care']) })).toEqual({ 'Fl care': ['Billing', 'Booking', 'Wiki'], Personal: ['Garden site'] });

    // Status/time prefixes ("Urgent:", "Blocked:", etc.) neither pull a private thread into a hidden client group nor pull hidden client rows into visible "Urgent".
    const urgentPicked = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('fl-care', 'Fl care', { githubOrgs: ['fl-care'] }),
        workspace('home', 'Personal', { fallback: true }),
      ],
      hidden: new Set(['fl-care']),
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'billing', 'fl-care/billing'), project('misc', 'projects'),
      ], [
        thread('a', 'Urgent: Booking', { made: 20 }),
        thread('b', 'Urgent: Billing', { made: 20 }),
        thread('misc', 'Urgent: Garden site', { made: 2 }),
      ])],
    });
    const urgentWork = gather(urgentPicked);
    for (const repo of ['repository:github.com/fl-care/app', 'repository:github.com/fl-care/billing']) {
      urgentWork.places.get(repo)!.picked = 'fl-care';
      urgentWork.places.get(repo)!.setting = 'fl-care';
    }
    const urgentOut = sortByRules(urgentPicked, urgentWork);
    expect(urgentOut.workstreams.filter(({ group }) => group === 'fl-care').map(({ name }) => name).sort()).toEqual(['Billing', 'Booking']);
    expect(urgentOut.workstreams.filter(({ group }) => group === 'home').map(({ name }) => name).sort()).toEqual(['Urgent garden site']);

    const urgentSecondClient = facts({
      hidden: new Set(['found:fl-care']),
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'billing', 'fl-care/billing'), project('w', 'wiki', 'fl-care/wiki'), project('k', 'api', 'fl-care/api'),
        project('s1', 'shop', 'contoso/shop'), project('s2', 'site', 'contoso/site'), project('s3', 'docs', 'contoso/docs'),
      ], [
        thread('a', 'Urgent: Booking', { made: 20 }),
        thread('b', 'Urgent: Billing', { made: 20 }),
        thread('w', 'Wiki', { made: 20 }),
        thread('k', 'Api', { made: 20 }),
        thread('s1', 'Shop', { made: 20 }),
        thread('s2', 'Site', { made: 20 }),
        thread('s3', 'Docs', { made: 20 }),
      ])],
    });
    const outUrgent = list(urgentSecondClient);
    expect(outUrgent['Fl care']).toEqual(['Api', 'Wiki']);
    expect(outUrgent.Urgent).toEqual(['Billing', 'Booking']);
  });

  it('never duplicate Website 2 or produce Website 2 2 when a numbered row ranks first', () => {
    const linearAt = (ws: string, title: string, key: string) => {
      const one = row('linear:linearProjects', title, null, [[key, 'Do it']], 'acme');
      return { ...one, id: `acme:linear:linearProjects:${ws}`, issues: one.issues.map((issue) => ({ ...issue, url: `https://linear.app/${ws}/issue/${key}` })) };
    };
    const given = facts({
      ownWorkspaces: true,
      workspaces: [workspace('acme', 'Acme', { trackerSources: ['linear'], fallback: true })],
      board: [
        linearAt('ws-a', 'Website 2', 'AA-1'),
        linearAt('ws-b', 'Website 2', 'BB-1'),
        linearAt('ws-c', 'Website', 'CC-1'),
        linearAt('ws-d', 'Website', 'DD-1'),
      ],
    });
    const out = list(given).Acme;
    expect(out).toHaveLength(4);
    expect(new Set(out.map((n) => n.toLowerCase())).size).toBe(4);
    expect(out.every((n) => !/\d\s+\d$/.test(n))).toBe(true);
  });

  it('keep a single client\'s folder group whole beside a personal thread or single-row T3 group', () => {
    const { machines: [studio], ...rest } = products();
    const singleClient = (extraThreads: typeof studio.threads) => ({
      ...rest,
      machines: [{
        ...studio,
        projects: [...studio.projects.filter(({ id }) => id !== 'shop'), project('misc', 'projects')],
        threads: [...studio.threads.filter(({ projectId }) => projectId !== 'shop'), ...extraThreads],
      }],
    });
    expect(list(singleClient([thread('misc', 'Personal: Taxes', { made: 20 })]))).toEqual({ Doorman: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Wiki'], Personal: ['Taxes'] });
    expect(list(singleClient([thread('misc', 'Guitar', { made: 20, group: 'Hobby' })]))).toEqual({ Doorman: ['Bells', 'Hinges', 'Locks'], Fabrikam: ['Booking', 'Wiki'], Hobby: ['Guitar'] });
  });

  it('keep two same-named projects from two client initiatives apart, and still rename the group to the client\'s word', () => {
    const given = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('s', 'shop', 'contoso/shop'),
      ], [
        ...titled('a', 'Fabrikam: Booking', 'Fabrikam: Wiki'),
        thread('a', 'Fix it', { by: 'agent', moved: 1, pulls: steps('fabrikam-labs/app') }),
        thread('s', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [
        doors,
        { ...row('plane:planeProjects', 'Dashboard', 'Fabrikam Web', [['FW-1', 'Web charts']]), id: 'work:plane:planeProjects:dashboard-web' },
        { ...row('plane:planeProjects', 'Dashboard', 'Fabrikam Mobile', [['FM-1', 'Mobile charts']]), id: 'work:plane:planeProjects:dashboard-mobile' },
      ],
    });
    const out = list(given);
    expect(Object.keys(out).sort()).toEqual(['Fabrikam', 'Personal']);
    expect(out.Fabrikam.filter((name) => /dashboard/i.test(name))).toHaveLength(2);
  });

  it('drop the old group name when a whole group joins a client, unless two rows would then share a name', () => {
    // Whole tracker group "Fabrikam OS" moves into "Fabrikam" (from fabrikam-labs): rows drop "Fabrikam OS", and "Fabrikam labs website" drops "Fabrikam labs".
    const joined = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fabrikam-labs/app'), project('w', 'fabrikam-labs-website', 'fabrikam-labs/fabrikam-labs-website'), project('s', 'shop', 'contoso/shop'),
      ], [
        ...titled('a', 'Fabrikam: Booking', 'Fabrikam: Wiki'),
        thread('a', 'Fix it', { by: 'agent', moved: 1, pulls: steps('fabrikam-labs/app') }),
        thread('w', 'Update the footer', { made: 20 }),
        thread('s', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [
        doors,
        row('plane:planeProjects', 'Fabrikam OS - Home dashboard', 'Fabrikam OS', [['HD-1', 'Cards']]),
        row('plane:planeProjects', 'Fabrikam OS Patient portal', 'Fabrikam OS', [['PP-1', 'Sign in']]),
        row('plane:planeProjects', 'Fabrikam OS - API and sign-in', 'Fabrikam OS', [['AS-1', 'Tokens']]),
      ],
    });
    expect(list(joined)).toEqual({
      Fabrikam: ['API and sign-in', 'Booking', 'Doors', 'Home dashboard', 'Patient portal', 'Website', 'Wiki'],
      Personal: ['Lamps'],
    });

    // Short client name ("Fab") + "Fab OS": non-colliding rows drop "Fab OS", while a colliding row keeps its disambiguator.
    expect(short(
      row('plane:planeProjects', 'Fab OS - Home dashboard', 'Fab OS', [['HD-1', 'Cards']]),
      row('plane:planeProjects', 'Fab OS - Patient portal', 'Fab OS', [['PP-1', 'Sign in']]),
      row('plane:planeProjects', 'Fab OS - API and sign-in', 'Fab OS', [['AS-1', 'Tokens']]),
      row('plane:planeProjects', 'Fab OS - Booking', 'Fab OS', [['BO-1', 'Calendar']]),
    )).toEqual({
      Fab: ['API and sign-in', 'Booking', 'Doors', 'Home dashboard', 'OS booking', 'Patient portal', 'Wiki'],
      Personal: ['Lamps'],
    });

    // Two merged tracker groups colliding on "Dashboard" keep their old group disambiguator without repeating the client.
    expect(short(
      row('plane:planeProjects', 'Fab Web - Dashboard', 'Fab Web', [['FW-1', 'Web charts']]),
      row('plane:planeProjects', 'Fab Web - Billing', 'Fab Web', [['FW-2', 'Invoices']]),
      row('plane:planeProjects', 'Fab Mobile - Dashboard', 'Fab Mobile', [['FM-1', 'Mobile charts']]),
      row('plane:planeProjects', 'Fab Mobile - Push', 'Fab Mobile', [['FM-2', 'Alerts']]),
    )).toEqual({
      Fab: ['Billing', 'Booking', 'Doors', 'Mobile dashboard', 'Push', 'Web dashboard', 'Wiki'],
      Personal: ['Lamps'],
    });

    // Sub-area titles absorbed into the client group and "Fabrikam labs website" threads/repos drop the full prefix cleanly.
    expect(groupsOf({ app: 'fabrikam/app' }, titled('app', 'Fabrikam: Booking', 'Fabrikam: Wiki', 'Fabrikam mobile: Login', 'Fabrikam mobile: Sounds', 'Fabrikam labs website'), ['fabrikam/fabrikam-labs-portal']))
      .toEqual({ Fabrikam: ['Booking', 'Login', 'Portal', 'Sounds', 'Website', 'Wiki'], Personal: ['Lamps'] });

    // Without a mark, only entity words (including "labs", not singular "lab") are stripped — "team", "app", and "lab" stay part of the workstream name.
    expect(groupsOf(
      { app: 'contoso/app' },
      titled('app', 'Contoso team calendar', 'Contoso calendar', 'Contoso app redesign', 'Contoso lab orders', 'Contoso orders'),
      ['contoso/contoso-app-portal', 'contoso/contoso-portal'],
    )).toEqual({ Contoso: ['App portal', 'App redesign', 'Calendar', 'Lab orders', 'Lamps', 'Orders', 'Portal', 'Team calendar'] });

    // A small group falling into the catch-all group keeps its prefix so its rows stay identifiable.
    expect(list(facts({ board: [
      row('plane:planeProjects', 'Doorman - Website', null, [['DW-1', 'Header']]),
      row('plane:planeProjects', 'Doorman - Bells', null, [['DB-1', 'Chime']]),
      row('plane:planeProjects', 'Till - Website', null, [['TW-1', 'Prices']]),
      row('plane:planeProjects', 'Till - Receipts', null, [['TR-1', 'PDF']]),
    ] }))).toEqual({ Work: ['Doorman bells', 'Doorman website', 'Till receipts', 'Till website'] });
  });
});

describe('repositories', () => {
  it('stand for the work where the titles of threads are only tasks', () => {
    expect(list(facts({
      machines: [machine('Studio', [project('a', 'shop', 'danareyes/shop'), project('b', 'acme-web-app', 'acme/acme-web-app'), project('c', 'dotfiles', 'danareyes/dotfiles', true)], [
        thread('a', 'Fix login redirect loop', { made: 2 }), thread('a', 'Dark mode toggle', { made: 1 }), thread('a', 'Update dependencies', { made: 6, moved: 6 }),
        thread('b', 'Investigate slow queries', { made: 3 }), thread('c', 'Add fish shell config', { made: 20, moved: 20 }),
      ])],
    }))).toEqual({ Work: ['Acme web app', 'Dotfiles', 'Shop'] });
  });

  it('alone make a row only with an open pull request or a thread of the person\'s', () => {
    const at = (name: string, line: object) => many(3, (letter, i) => thread(name, `Step ${letter}`, { by: 'agent', moved: 2, ...line, ...(i ? {} : { id: name }) }));
    expect(list(facts({ machines: [machine('Studio', ['tools', 'shop', 'blog'].map((name) => project(name, name, `danareyes/${name}`)), [
      ...at('tools', { merged: [['danareyes/tools', 1, 'Licence']] }), ...at('shop', { pulls: [['danareyes/shop', 3, 'Step']] }), thread('blog', 'Fix the feed', { made: 1 }),
    ])] }))).toEqual({ Work: ['Blog', 'Shop'] });
  });

  it('keep the name of their group where the rest is no name without it', () => {
    expect(list(facts({
      ownWorkspaces: true, workspaces: [workspace('bakery', 'Bakery', { githubOrgs: ['bakery'], fallback: true })],
      machines: [machine('Studio', ['bakery-and-shop-check', 'bakery-oven'].map((name) => project(name, name, `bakery/${name}`)), [
        thread('bakery-and-shop-check', 'Fix the login', { made: 1 }), thread('bakery-oven', 'Fix the timer', { made: 1 }),
      ])],
    }))).toEqual({ Bakery: ['Bakery and shop check', 'Oven'] });
  });

  it('are not named after the person whose name stands before their branches', () => {
    expect(list(facts({ machines: [machine('Studio', [project('a', 'shop', 'acme/shop')], many(3, (letter, i) =>
      thread('a', `Step ${letter}`, { by: 'agent', branch: `dana-reyes/step-${letter}`, pulls: [['acme/shop', i + 1, `Step ${letter}`, `dana-reyes/step-${letter}`]] })))] }))).toEqual({ Work: ['Shop'] });
  });

  it('stay one piece of work when many threads in them look like names', () => {
    const crowd = ['Login page redesign', 'Dark mode toggle', 'Product image zoom', 'Order history pages', 'Search typo tolerance', 'Cart reducer'];
    expect(list(facts({ machines: [machine('Studio', [project('a', 'shop', 'northwind/shop')], crowd.map((title) => thread('a', title)))] }))).toEqual({ Work: ['Shop'] });
  });

  it('have the agents of a thread that names nothing, wherever these work', () => {
    const given = facts({
      machines: [machine('Studio', [project('s', 'shop', 'danareyes/shop'), project('m', 'monorepo', 'danareyes/monorepo')], [
        thread('s', 'Shop', { made: 20 }), thread('s', 'Fix the login', { id: 'login', made: 1 }), thread('m', 'Loyalty points', { made: 20 }), thread('m', 'Gift cards', { made: 20 }),
        thread('m', 'Look at the tokens', { by: 'agent', from: 'Studio:login' }),
      ])],
    });
    expect(inside(given, 'Shop').threads).toBe(3);
  });

  it('of one name stay two when they have two owners', () => {
    const owners = ['acme', 'globex'];
    expect(list(facts({
      machines: [machine('Studio', owners.map((owner) => project(owner, 'website', `${owner}/website`)), owners.map((owner) => thread(owner, 'Fix the login', { made: 1 })))],
    }))).toEqual({ Work: ['Globex website', 'Website'] });
  });

  it('add no other name that only differs in how it is written', () => {
    const { workstreams } = sortByRules(facts({
      machines: [machine('Studio', [project('a', 'patient-app', 'acme/patient-app')], [thread('a', 'Patient App HQ', { made: 9 }), thread('a', 'Patient app / Booking', { made: 9 })])],
      board: [row('plane:planeProjects', 'patient app', null, [['PA-1', 'Push notices']])],
    }));
    expect(workstreams.map(({ name, others }) => [name, others])).toEqual([['Patient App', []]]);
  });

  it('join when they only hold different parts', () => {
    const names = ['notes-api', 'notes-web', 'notes-ios', 'recipes', 'recipe-scraper', 'weatherStation'];
    const given = facts({ machines: [machine('Studio', names.map((name) => project(name, name, `danareyes/${name}`)), names.map((name) => thread(name, 'Fix the sync', { made: 1 })))] });
    expect(list(given)).toEqual({ Work: ['Notes', 'Recipe scraper', 'Recipes', 'Weather station'] });
    expect(inside(given, 'Notes').places).toEqual(['danareyes/notes-api', 'danareyes/notes-web', 'danareyes/notes-ios']);
  });

  it('take in the threads of agents that nobody can be named for', () => {
    const given = facts({
      machines: [machine('Studio', [project('a', 'orbit', 'danareyes/orbit')], [
        thread('a', 'Launch: Orbit', { made: 6, pinned: true }), ...many(20, (letter, i) => thread('a', `Orbit W${i + 1}: Step ${letter}`, { by: 'agent', made: 2 })),
      ])],
      board: [reviews([pull('danareyes/orbit', 4, 'Change the words')])],
    });
    expect(list(given)).toEqual({ Work: ['Orbit'] });
    expect(inside(given, 'Orbit')).toMatchObject({ threads: 21, pulls: [4] });
  });

  it('that several share give a pull request to whoever opened it, and to no one else', () => {
    const given = facts({
      machines: [machine('Studio', [project('a', 'monorepo', 'northwind/monorepo')], [
        thread('a', 'Northwind: Loyalty points', { id: 'l' }), thread('a', 'Northwind: Gift cards'), thread('a', 'Count the points', { by: 'agent', under: 'l', pulls: [['northwind/monorepo', 5, 'Count them']] }),
      ])],
      board: [reviews([pull('northwind/monorepo', 5, 'Count them'), pull('northwind/monorepo', 6, 'Bump the build tools')])],
    });
    expect(inside(given, 'Loyalty points').pulls).toEqual([5]);
    expect(inside(given, 'Gift cards').pulls).toEqual([]);
    expect(inside(given, 'Northwind').pulls).toEqual([6]);
  });
});

describe('a thread that names nothing', () => {
  const groupOf = (...more: ReturnType<typeof thread>[]) => sortByRules(facts({
    machines: [machine('Studio', [project('a', 'ledger', 'contoso/ledger'), project('b', 'site', 'contoso/site'), project('c', 'shop', 'contoso/shop')], [
      thread('a', 'Northwind: Billing'), thread('a', 'Northwind: Staff portal'), thread('a', 'Why is this slow?', { id: 'slow', made: 1 }), thread('b', 'Contoso: Website'), thread('c', 'Contoso: Shop'), ...more,
    ])],
  })).groups.find(({ threads }) => threads.includes('Studio:slow'))?.name;

  it('is with the work of its repository, whoever owns that', () => {
    expect(groupOf()).toBe('Northwind');
  });

  it('is with the owner when the work there is of several groups', () => {
    expect(groupOf(thread('a', 'Contoso: Newsletter'))).toBe('Contoso');
  });
});

describe('trackers', () => {
  it('are enough without a T3', () => {
    const given = facts({ board: [
      row('linear:linearProjects', 'Mobile app', 'Northwind', [['NW-1', 'Push notices']]), row('linear:linearProjects', 'Onboarding emails', 'Northwind', [['NW-2', 'Welcome mail']]),
      row('linear:linearProjects', 'Price list', 'Northwind', [['NW-4', 'New prices']]),
      row('linear:linearTeams', 'Northwind', null, [['NW-3', 'Renew the certificate', { by: 'Dana Reyes' }]]),
    ] });
    expect(list(given)).toEqual({ Northwind: ['Mobile app', 'Onboarding emails', 'Price list'] });
    expect(inside(given, 'Northwind').tasks).toEqual(['NW-3']);
  });

  it('of a whole company show what the person works on', () => {
    const others = many(26, (letter) => row('linear:linearProjects', `Project ${letter}${letter}${letter}`, 'Engineering', [[`EN-${letter}`, 'Do a thing', { by: 'Omar Haddad' }]]));
    const given = facts({
      mine: new Set(['EN-1']),
      board: [...others, row('linear:linearProjects', 'Single sign-on', 'Engineering', [['EN-1', 'Okta'], ['EN-2', 'Google']]), row('linear:linearTeams', 'Engineering', null, [['EN-3', 'Water the plants', { by: 'Dana Reyes' }]])],
    });
    expect(list(given)).toEqual({ Work: ['Single sign-on'] });
    expect(inside(given, 'Work').tasks).toEqual(['EN-3']);
  });

  it('keep what is quiet and leave out what is over', () => {
    const at = (title: string, state: 'started' | 'completed', moved: number, by: string | null = null) => row('plane:planeProjects', title, null, [[title, 'Do a thing', { state, moved, by }]]);
    expect(list(facts({ board: [
      at('Open for weeks', 'started', 50), at('Open for months', 'started', 70), at('Yours for months', 'started', 70, 'Dana Reyes'), at('Done last week', 'completed', 10), at('Done long ago', 'completed', 40, 'Dana Reyes'),
    ] }))).toEqual({ Work: ['Open for weeks', 'Yours for months'] });
  });

  it('keep the name of a project when a second thread goes into detail about it', () => {
    expect(list(facts({
      machines: [machine('Studio', [project('a', 'platform', 'acme/platform')], [thread('a', 'KNOW HQ', { made: 25 }), thread('a', 'Knowledge base hiring', { made: 9 })])],
      board: [row('plane:planeProjects', 'Knowledge base', null, [['KNOW-1', 'How we hire']])],
    }))).toEqual({ Work: ['Knowledge base'] });
  });

  it('find the project of an issue when a workspace claims its whole team', () => {
    const board = row('linear:linearTeams', 'Northwind', null, [['NW-1', 'Push notices'], ['NW-2', 'Renew the certificate']]);
    const within = { scope: 'linearProjects' as const, entity: { id: 'm', name: 'Mobile app' }, parent: 'Northwind' };
    const given = facts({ board: [{ ...board, issues: board.issues.map((issue, i) => (i ? issue : { ...issue, within })) }], mine: new Set(['NW-2']) });
    expect(list(given)).toEqual({ Work: ['Mobile app'] });
    expect(inside(given, 'Mobile app').tasks).toEqual(['NW-1']);
    expect(inside(given, 'Work').tasks).toEqual(['NW-2']);
  });
});

describe('folders', () => {
  it('say nothing of the work in them', () => {
    expect(list(facts({
      machines: [machine('Dana’s MacBook', [project('a', 'projects'), project('b', 'Dana’s MacBook')], [
        thread('a', 'Plan the trip to Lisbon', { made: 9 }), thread('a', 'Write a cover letter', { made: 1, pinned: true }), thread('b', 'Summarize this PDF', { made: 1 }), thread('b', 'Recetas de cocina'),
        thread('a', 'What is a good name for a cat?', { made: 9 }), thread('a', 'https://example.com/a', { made: 9, pinned: true }), thread('a', '🎸', { made: 9 }), thread('a', 'private: letter', { made: 9 }),
      ])],
    }))).toEqual({ Work: ['Recetas de cocina', 'Trip to Lisbon'] });
  });

  it('make no row without a name when they are only called after a mark', () => {
    for (const name of ['HQ', 'Todo']) expect(list(facts({ machines: [machine('Studio', [project('a', name)], [thread('a', 'Fix the login', { made: 1 })])] }))).toEqual({});
  });

  it('are the work when their threads are only its tasks', () => {
    expect(list(facts({
      machines: [machine('Studio', [project('a', 'Garden plan')], [thread('a', 'Compare two hoses', { made: 1 }), thread('a', 'Order the seeds', { made: 1 })])],
    }))).toEqual({ Work: ['Garden plan'] });
  });

  it('make a group when enough pieces of work are in them, without the mark on its name', () => {
    const inFolder = (...titles: string[]) => list(facts({ machines: [machine('Studio', [project('a', 'Northwind HQ')], titles.map((title) => thread('a', title)))] }));
    expect(inFolder('Newsletter', 'Trade fair', 'Price list')).toEqual({ Northwind: ['Newsletter', 'Price list', 'Trade fair'] });
    expect(inFolder('Newsletter', 'Trade fair')).toEqual({ Work: ['Newsletter', 'Trade fair'] });
  });
});

it('has nothing to show for somebody who has nothing yet', () => {
  expect(list(facts({}))).toEqual({});
});
