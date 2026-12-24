import { describe, expect, it } from 'vitest';
import { askPlan, held, type Ids } from '../../__tests__/made-up-plan.js';
import { facts, machine, project, pull, reviews, row, thread } from '../../__tests__/made-up-work.js';
import type { WorkspaceDefinition } from '../../types.js';
import { answerSchema } from './answer.js';
import type { WorkFacts } from './facts.js';
import type { LastList } from './last.js';
import type { Settled } from './question.js';
import type { Sorted, SortedWorkstream } from './rules.js';

/** Works for two clients and for themself. Nobody wrote a settings file. */
const busy = (more: Partial<WorkFacts> = {}) => facts({
  machines: [machine('Studio', [
    project('pa', 'patient-app', 'northwind/patient-app'), project('px', 'px-mobile', 'northwind/px-mobile'), project('pf', 'platform', 'northwind/platform'),
    project('sw', 'shop-web', 'contoso/shop-web'), project('home', 'Personal'),
  ], [
    thread('pa', 'Northwind: Patient app', { id: 'patient', made: 40 }), ...['a', 'b', 'c'].map((letter) => thread('pa', `Booking test ${letter}`, { by: 'agent', from: 'Studio:patient' })),
    thread('px', 'Push notices', { by: 'agent', pulls: [['northwind/px-mobile', 3, 'Push notices']] }),
    thread('pf', 'Northwind: Billing', { id: 'billing', made: 20 }), thread('pf', 'Northwind: Reports', { id: 'reports', made: 9 }), thread('pf', 'Northwind: Exports', { id: 'exports', made: 8 }),
    thread('pf', 'Weekly file', { by: 'agent', from: 'Studio:exports' }),
    thread('sw', 'Contoso / Shop', { id: 'shop', made: 25 }), thread('sw', 'Contoso / Newsletter', { id: 'news', made: 12 }),
    thread('home', 'Taxes 2026', { made: 12 }), thread('home', 'Lisbon trip', { made: 6 }), thread('home', 'Why is my printer offline?', { made: 2 }),
  ])],
  board: [
    row('linear:linearProjects', 'Platform', 'Northwind', [
      ['NW-31', 'Billing: retry failed invoices', { by: 'Dana Reyes' }], ['NW-35', 'Reports: weekly PDF'], ['NW-36', 'Exports: file for the accountant'], ['NW-37', 'Move the servers'],
    ]),
    reviews([pull('contoso/shop-web', 7, 'Correct the footer', true)]),
  ],
  ...more,
});
const BY_RULES = { Personal: ['Lisbon trip', 'Taxes 2026'], Northwind: ['Billing', 'Exports', 'Patient app', 'Px mobile', 'Reports'], Contoso: ['Newsletter', 'Shop'] };

type Say = { name?: unknown; group?: unknown; has?: unknown };
/** An answer that takes these entries, and leaves every other row as it was sent, unless it is one that the plan forgot. */
const but = (ids: Ids, workstreams: Say[], groups: unknown[] = [], forgot: string[] = []) => {
  const named = new Set([...workstreams.flatMap(({ has }) => (Array.isArray(has) ? has : [])), ...ids.rows(...forgot)]);
  return { groups, workstreams: [...workstreams, ...ids.same().workstreams.filter(({ has: [id] }) => !named.has(id))] };
};

describe('what the plan says of the work', () => {
  it('puts two names for one thing together, with all that belongs to both', async () => {
    const { list, inside } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Patient app', group: ids.group('Northwind'), has: ids.rows('Patient app', 'Px mobile') }]));
    expect(list).toEqual({ ...BY_RULES, Northwind: ['Billing', 'Exports', 'Patient app', 'Reports'] });
    expect(inside('Patient app')).toEqual({
      namedBy: 'plan', others: ['Px mobile'], threads: ['Northwind: Patient app'], agents: 4, places: ['northwind/patient-app', 'northwind/px-mobile'], tasks: [], pulls: [3],
    });
  });

  it('keeps both parts of a project that two rows shared', async () => {
    const { inside } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Reports & Exports', group: ids.group('Northwind'), has: ids.rows('Reports', 'Exports') }]));
    expect(inside('Reports & Exports')).toMatchObject({ threads: ['Northwind: Exports', 'Northwind: Reports'], agents: 1, tasks: ['NW-35', 'NW-36'], places: ['Platform', 'northwind/platform'] });
    expect(inside('Billing').tasks).toEqual(['NW-31']);
  });

  it('names a row, and says who gave it the name', async () => {
    const { inside } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Online shop', group: ids.group('Contoso'), has: [ids.row('Shop')] }]));
    expect(inside('Online shop')).toMatchObject({ namedBy: 'plan', others: ['Shop'], pulls: [7] });
  });

  it('takes one thread out of a row, with the agents that work for it', async () => {
    const taking = (ids: Ids) => [{ name: 'Reports & Exports', group: ids.group('Northwind'), has: [ids.row('Reports'), ids.thread('Northwind: Exports')] }];
    const { inside } = await askPlan(busy(), (ids) => but(ids, taking(ids)));
    expect(inside('Reports & Exports')).toMatchObject({ threads: ['Northwind: Exports', 'Northwind: Reports'], agents: 1, tasks: ['NW-35'] });
    expect(inside('Exports')).toMatchObject({ threads: [], agents: 0, tasks: ['NW-36'] });
    // When nothing else speaks for the row, all of it goes along.
    const whole = await askPlan(busy(), (ids) => but(ids, taking(ids), [], ['Exports']));
    expect(whole.list.Northwind).toEqual(['Billing', 'Patient app', 'Px mobile', 'Reports & Exports']);
    expect(whole.inside('Reports & Exports').tasks).toEqual(['NW-35', 'NW-36']);
  });

  it('takes a repository out of a row, and leaves the rest where it was', async () => {
    const { inside } = await askPlan(busy(), (ids) => but(ids, [
      { name: 'Patient app', group: ids.group('Northwind'), has: ids.rows('Patient app', 'Px mobile') }, { name: 'Booking', group: ids.group('Northwind'), has: [ids.place('px-mobile')] },
    ]));
    expect(inside('Booking')).toMatchObject({ threads: [], agents: 1, places: ['northwind/px-mobile'], pulls: [3] });
    expect(inside('Patient app')).toMatchObject({ agents: 3, places: ['northwind/patient-app'] });
  });

  it('makes a workstream of a thread that was in none', async () => {
    const { list, sorted } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Printer at home', group: ids.group('Personal'), has: [ids.thread('Why is my printer offline?')] }]));
    expect(list.Personal).toEqual(['Lisbon trip', 'Printer at home', 'Taxes 2026']);
    expect(sorted.groups.flatMap(({ threads }) => threads)).toEqual([]);
  });

  it('adds a group for several rows, and none for one', async () => {
    const move = (names: string[]) => askPlan(busy(), (ids) => but(ids, names.map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Family' }]));
    expect((await move(['Taxes 2026', 'Lisbon trip'])).list).toEqual({ Northwind: BY_RULES.Northwind, Contoso: BY_RULES.Contoso, Family: ['Lisbon trip', 'Taxes 2026'] });
    expect((await move(['Taxes 2026'])).list).toEqual(BY_RULES);
  });

  it('calls a group by the name that the plan gives it, and takes along what lies loose in one that went into another', async () => {
    const renamed = await askPlan(busy(), (ids) => but(ids, [], [{ id: ids.group('Contoso'), name: 'Contoso Retail' }]));
    expect(renamed.list).toEqual({ Personal: BY_RULES.Personal, Northwind: BY_RULES.Northwind, 'Contoso Retail': BY_RULES.Contoso });
    const moved = await askPlan(busy(), (ids) => but(ids, ['Billing', 'Reports', 'Exports', 'Patient app', 'Px mobile'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    expect(moved.sorted.groups.map(({ name }) => name)).toEqual(['Work', 'Personal', 'Contoso', 'Clinics']);
    expect(moved.sorted.homes.get('linear:linearProjects:platform')).toBe('found:clinic');
  });

  it('asks nobody when there is nothing to sort', async () => {
    const { result } = await askPlan(facts({}), () => { throw new Error('asked'); });
    expect(result).toMatchObject({ plan: null, why: null, sorted: { workstreams: [] } });
  });
});

describe('an answer that is wrong', () => {
  const renaming = (name: unknown) => (ids: Ids) => but(ids, [{ name, group: ids.group('Contoso'), has: [ids.row('Shop')] }, { name: 'Bills', group: ids.group('Northwind'), has: [ids.row('Billing')] }]);

  it.each([
    ['nothing', ''], ['spaces', '   '], ['no text', 7], ['only signs', '…!?'], ['an endless one', 'Shop '.repeat(40)], ['too many words', 'The shop with all of its pages and labels'],
    ['a repository', 'shop-web'], ['a repository with its owner', 'contoso/shop-web'], ['any slug', 'web_shop'], ['markup', '<b>Shop</b>'], ['a link', '[Shop](https://evil.example)'], ['an address', 'www.evil.example'],
    ['a key', 'NW-31 Shop'], ['what nobody sees', 'Shop\u202e pohs'], ['a time', 'Sprint 12'], ['the name of its group', 'Contoso'],
  ])('leaves a row its own name when the plan gives it %s', async (_what, name) => {
    const { list, inside } = await askPlan(busy(), renaming(name));
    expect(list).toEqual({ ...BY_RULES, Northwind: ['Bills', 'Exports', 'Patient app', 'Px mobile', 'Reports'] });
    expect(inside('Shop').namedBy).toBe('rule');
  });

  it.each([
    ['Contoso: Online shop', 'Online shop'], ['Contoso - Online shop', 'Online shop'], ['Contoso online shop', 'Online shop'], ['HQ: Online shop', 'Online shop'], ['Contoso and shop', 'Contoso and shop'],
  ])('reads "%s" as "%s"', async (name, read) => {
    expect((await askPlan(busy(), renaming(name))).list.Contoso).toEqual(['Newsletter', read].sort());
  });

  it('keeps the spelling of a name when the plan only writes the same words another way', async () => {
    const { list } = await askPlan(busy(), (ids) => but(ids, [['Patient App', 'Patient app'], ['PX Mobile', 'Px mobile']].map(([name, row]) => ({ name, group: ids.group('Northwind'), has: [ids.row(row)] }))));
    expect(list.Northwind).toEqual(['Billing', 'Exports', 'PX mobile', 'Patient app', 'Reports']);
  });

  it('gives a name to one row only, whoever obeyed a title that said otherwise', async () => {
    const { sorted, rules } = await askPlan(busy(), (ids) => ({ groups: [], workstreams: ids.sent.list.map(({ id, group }) => ({ name: 'Hacked', group, has: [id] })) }));
    expect(sorted.workstreams.map(({ name }) => name)).toEqual(['Hacked', ...rules.workstreams.slice(1).map(({ name }) => name)]);
  });

  it('lets no row take the name of one that stands', async () => {
    const { inside } = await askPlan(busy(), (ids) => ({ groups: [], workstreams: [{ name: 'Billing', group: ids.group('Northwind'), has: [ids.row('Reports')] }] }));
    expect(inside('Billing').tasks).toEqual(['NW-31']);
    expect(inside('Reports').tasks).toEqual(['NW-35']);
  });

  it.each<[string, (ids: Ids) => unknown]>([
    ['is empty', () => ({ groups: [], workstreams: [] })],
    ['names only what nobody asked about', () => ({ groups: [{ id: 'G99', name: 'Evil' }], workstreams: [{ name: 'Evil', group: 'G99', has: ['W99', 'T99', 'northwind/platform', 'Studio:billing'] }] })],
    ['names every row twice', (ids) => ({ groups: [], workstreams: [...ids.same().workstreams, ...ids.same().workstreams].map((one, i) => ({ ...one, name: `Row ${'abcdefghijklmnopqrst'[i]}` })) })],
    ['puts everything into one row', (ids) => ({ groups: [], workstreams: [{ name: 'Everything', group: ids.group('Northwind'), has: ids.sent.list.map(({ id }) => id) }] })],
    ['holds nothing that is an entry', () => ({ groups: 'none', workstreams: [null, 'W1', 7, {}, { name: 'Shop' }, { name: 'Shop', group: 'G1', has: 'W1' }] })],
    ['is no list', () => ({ workstreams: 'none' })],
    ['is only prose', () => 'Here is your list.'],
  ])('leaves the list as the rules have it when it %s', async (_what, say) => {
    expect((await askPlan(busy(), say)).list).toEqual(BY_RULES);
  });

  it('finds the list in an answer with words around it, and takes what came whole of half an answer', async () => {
    const said = (ids: Ids) => JSON.stringify({ groups: [], workstreams: [{ name: 'Online shop', group: ids.group('Contoso'), has: [ids.row('Shop')] }, { name: 'Bills', group: ids.group('Northwind'), has: [ids.row('Billing')] }] }, null, 2);
    const wrapped = await askPlan(busy(), (ids) => `Here it is, by {group}:\n\`\`\`json\n${said(ids)}\n\`\`\`\nTell me if "Bills" is wrong.`);
    expect(wrapped.list).toEqual({ ...BY_RULES, Contoso: ['Newsletter', 'Online shop'], Northwind: ['Bills', 'Exports', 'Patient app', 'Px mobile', 'Reports'] });
    const half = await askPlan(busy(), (ids) => said(ids).slice(0, said(ids).indexOf('Bills') + 3));
    expect(half.list).toEqual({ ...BY_RULES, Contoso: ['Newsletter', 'Online shop'] });
  });

  it('reads signs inside a name as what they are, and an endless answer in no time', () => {
    const entry = { name: 'A \\ " } ] b', group: 'G1', has: ['W1'] };
    expect(answerSchema.parse(`{"workstreams":[${JSON.stringify(entry)},{"name":"B \\" }]}`)).toEqual({ groups: [], workstreams: [entry] });
    const deep = 300_000;
    expect(answerSchema.safeParse(`{"workstreams":${'['.repeat(deep)}${']'.repeat(deep)}}`).success).toBe(true);
    expect(answerSchema.safeParse(`{"workstreams":${'['.repeat(deep)}${']'.repeat(deep - 9)}`).success).toBe(true);
  });

  it('counts only what one entry names alone', async () => {
    const { list } = await askPlan(busy(), (ids) => but(ids, [
      { name: 'Bills', group: ids.group('Northwind'), has: ids.rows('Billing', 'Reports') }, { name: 'Papers', group: ids.group('Northwind'), has: ids.rows('Exports', 'Reports') },
    ]));
    expect(list.Northwind).toEqual(['Bills', 'Papers', 'Patient app', 'Px mobile', 'Reports']);
  });

  it('keeps a row together that falls into too many parts, and a list that gets far more rows', async () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
    const crowd = facts({ machines: [machine('Studio', [project('p', 'shop', 'contoso/shop')], letters.map((letter, i) => thread('p', `${letter.toUpperCase()}${letter} garden`, { id: letter, group: 'Contoso', made: 9, pinned: i < 3 })))] });
    const { rules, work } = await askPlan(crowd, () => ({}));
    const { sorted } = await askPlan(crowd, ({ sent }) => ({ groups: [], workstreams: [...sent.list.flatMap(({ threads }) => Object.keys(threads ?? {})), ...sent.groups.flatMap(({ loose }) => Object.keys(loose ?? {}))].map((id, i) => ({ name: `Thing ${letters[i]}`, group: 'G1', has: [id] })) }));
    expect(sorted.workstreams.length).toBeLessThanOrEqual(rules.workstreams.length + 8);
    expect(held(work, sorted).threads).toEqual(held(work, rules).threads);
  });
});

const workspace = (id: string, label: string, more: object = {}): WorkspaceDefinition => ({
  id, label, description: null, threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], isolated: false, ...more,
} as unknown as WorkspaceDefinition);
/** Has a settings file with a client that is kept apart, a client, and what they make themself. */
const studio = (more: Partial<WorkFacts> = {}) => facts({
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
const FILED = { Clinic: ['Billing', 'Patient records'], 'Studio: Clients': ['Harbour site'], 'Studio: Products': ['Tally', 'Village dentist'], Personal: ['Lisbon trip', 'Pocket ledger', 'Taxes 2026'] };

describe('borders', () => {
  const move = (given: WorkFacts, name: string, group: string) => askPlan(given, (ids) => but(ids, [{ name, group: ids.group(group), has: [ids.row(name)] }]));

  it('has the groups of the settings file as they are', async () => {
    expect((await askPlan(studio(), (ids) => ids.same())).list).toEqual(FILED);
    const { sorted, rules } = await askPlan(studio(), (ids) => but(ids, [], ['Clinic', 'Studio: Clients', 'Studio: Products'].map((name) => ({ id: ids.group(name), name: `${name} two` }))));
    expect(sorted.groups).toEqual(rules.groups);
  });

  it('lets nothing into or out of a group that is kept apart', async () => {
    expect((await move(studio(), 'Billing', 'Studio: Products')).list).toEqual(FILED);
    expect((await move(studio(), 'Tally', 'Clinic')).list).toEqual(FILED);
    const { inside } = await askPlan(studio(), (ids) => but(ids, [{ name: 'Billing', group: ids.group('Clinic'), has: [...ids.rows('Billing', 'Tally'), ids.thread('Taxes 2026')] }]));
    expect(inside('Billing')).toMatchObject({ threads: ['Clinic: Billing'], places: ['Clinic', 'clinic-labs/clinic-api'] });
    expect(inside('Tally').threads).toEqual(['Tally']);
  });

  it('takes the owner of a repository for a guess, and a repository that the settings file names for certain', async () => {
    expect((await move(studio(), 'Village dentist', 'Studio: Clients')).list).toMatchObject({ 'Studio: Clients': ['Harbour site', 'Village dentist'], 'Studio: Products': ['Tally'] });
    expect((await move(studio(), 'Pocket ledger', 'Studio: Products')).list).toMatchObject({ 'Studio: Products': ['Pocket ledger', 'Tally', 'Village dentist'] });
    expect((await move(studio(), 'Harbour site', 'Studio: Products')).list).toEqual(FILED);
  });

  it('puts no work of one client into a row or a group of another', async () => {
    expect((await move(busy(), 'Shop', 'Northwind')).list).toEqual(BY_RULES);
    const { list, inside } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Apps', group: ids.group('Northwind'), has: ids.rows('Patient app', 'Px mobile', 'Shop') }]));
    expect(list).toEqual({ ...BY_RULES, Northwind: ['Apps', 'Billing', 'Exports', 'Reports'] });
    expect(inside('Apps').places).toEqual(['northwind/patient-app', 'northwind/px-mobile']);
  });

  it('asks about nothing in a group that the person hid, and leaves it alone', async () => {
    const { question, list, sorted } = await askPlan(studio(), (ids) => but(ids, [{ name: 'Clinic', group: 'N1', has: ids.rows('Tally', 'Village dentist') }], [{ id: 'N1', name: 'Clinic' }]), { hidden: new Set(['clinic']) });
    expect(question).not.toMatch(/patient records|clinic-api|"Clinic"/i);
    expect(list).toMatchObject({ Clinic: FILED.Clinic });
    expect(sorted.groups.filter(({ name }) => name === 'Clinic')).toHaveLength(1);
  });
});

describe('what the person changed', () => {
  const changed = (name: string, its: Settled) => ({ settled: (one: SortedWorkstream) => (one.name === name ? its : undefined) });

  it('keeps a name and a group of theirs, and lets new work join', async () => {
    const { inside, sorted } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Mobile', group: ids.group('Personal'), has: ids.rows('Patient app', 'Px mobile') }]), changed('Patient app', { name: true, group: true }));
    expect(inside('Patient app')).toMatchObject({ places: ['northwind/patient-app', 'northwind/px-mobile'] });
    expect(sorted.workstreams.find(({ name }) => name === 'Patient app')!.group).toBe('found:northwind');
  });

  it('gives a row that they moved a better name', async () => {
    expect((await askPlan(busy(), (ids) => but(ids, [{ name: 'Holiday in Lisbon', group: ids.group('Personal'), has: [ids.row('Lisbon trip')] }]), changed('Lisbon trip', { group: true }))).list.Personal).toEqual(['Holiday in Lisbon', 'Taxes 2026']);
  });

  it('takes nothing out of a row of theirs, and never makes one of two', async () => {
    const both = { settled: ({ name }: SortedWorkstream) => (['Billing', 'Reports'].includes(name) ? { parts: true } : undefined) };
    const { question, list } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Money', group: ids.group('Northwind'), has: ids.rows('Billing', 'Reports') }]), both);
    expect(JSON.parse(question.slice(question.lastIndexOf('\n'))).list.find(({ name }: { name: string }) => name === 'Billing')).toMatchObject({ settled: true, threads: ['Northwind: Billing'] });
    expect(list.Northwind).toHaveLength(BY_RULES.Northwind.length);
  });

  it('sends nothing of a row that they hid', async () => {
    const { question, list } = await askPlan(busy(), (ids) => ids.same(), changed('Taxes 2026', { hidden: true }));
    expect(question).not.toContain('Taxes');
    expect(list).toEqual(BY_RULES);
  });
});

describe('a second look', () => {
  /** What to keep of the first look: one row out of two, another name, and two rows in another group. */
  const first = async () => (await askPlan(studio(), (ids) => but(ids, [
    { name: 'Invoices', group: ids.group('Clinic'), has: [ids.row('Billing')] }, { name: 'Dentist', group: ids.group('Studio: Clients'), has: [ids.row('Village dentist')] },
    { name: 'Tally', group: ids.group('Studio: Products'), has: ids.rows('Tally', 'Pocket ledger') },
  ]))).result.last!;
  const THEN = { Clinic: ['Invoices', 'Patient records'], 'Studio: Clients': ['Dentist', 'Harbour site'], 'Studio: Products': ['Tally'], Personal: ['Lisbon trip', 'Taxes 2026'] };

  it('starts from what the first one made of the list, and says so', async () => {
    // It is kept in a file until then.
    const last: LastList = JSON.parse(JSON.stringify(await first()));
    const { question, list, sorted } = await askPlan(studio(), (ids) => ids.same(), { last });
    expect(list).toEqual(THEN);
    expect(sorted.workstreams.map(({ name, namedBy }) => [name, namedBy])).toEqual(last.workstreams.map(({ name, namedBy }) => [name, namedBy]));
    expect(JSON.parse(question.slice(question.lastIndexOf('\n'))).list.map(({ name, last: still }: { name: string; last?: true }) => [name, still])).toEqual(last.workstreams.map(({ name }) => [name, true]));
  });

  it('keeps the name and the group of what nothing changed, whatever the plan says now', async () => {
    const { list } = await askPlan(studio(), (ids) => but(ids, [
      { name: 'Teeth', group: ids.group('Studio: Products'), has: [ids.row('Dentist')] }, { name: 'Journey', group: ids.group('Studio: Products'), has: [ids.row('Lisbon trip')] },
    ]), { last: await first() });
    expect(list).toEqual(THEN);
  });

  it('puts what is new where the rules have it, and lets the plan place it', async () => {
    const given = studio();
    const { machines: [one] } = given;
    const grown = { ...given, machines: [{ ...one, threads: [...one.threads, thread('home', 'Garden shed', { made: 5 }), thread('dental', 'Dentist booking', { made: 5 })] }] };
    const { list } = await askPlan(grown, (ids) => but(ids, [{ name: 'Dentist and shed', group: ids.group('Studio: Clients'), has: ids.rows('Dentist', 'Garden shed') }]), { last: await first() });
    expect(list['Studio: Clients']).toContain('Dentist');
    expect(list.Personal).toEqual(['Lisbon trip', 'Taxes 2026']);
  });

  it('gives a new name to two rows that became one', async () => {
    const { list } = await askPlan(studio(), (ids) => but(ids, [{ name: 'Papers and trips', group: ids.group('Personal'), has: ids.rows('Taxes 2026', 'Lisbon trip') }]), { last: await first() });
    expect(list.Personal).toEqual(['Papers and trips']);
  });

  it('forgets a name when the work under it is another', async () => {
    const given = studio();
    const { machines: [one] } = given;
    const other = { ...given, machines: [{ ...one, threads: [...one.threads.filter(({ title }) => title !== 'Village dentist'), ...['Opening hours', 'Price list', 'Photos'].map((title) => thread('dental', title, { made: 9, pinned: true }))] }] };
    const { list } = await askPlan(other, (ids) => but(ids, ids.sent.list.filter(({ last }) => !last).map(({ id, group }, i) => ({ name: `Bakery ${'abcdefg'[i]}`, group, has: [id] }))), { last: await first() });
    expect(Object.values(list).flat()).toContain('Bakery a');
  });

  it('says why when nobody answers, and keeps what the last answer said', async () => {
    const why = { reason: 'no_room', note: 'Studio Max is out of room, so it did not sort your work.' } as const;
    const ask = async () => ({ ok: false, ...why } as const);
    const last = await first();
    const { result, list } = await askPlan(studio(), () => null, { last, ask });
    expect(result).toMatchObject({ plan: null, why });
    expect(list).toEqual(THEN);
    // It is still there for the look after this one.
    expect(result.last).toBe(last);
    const none = await askPlan(studio(), () => null, { ask });
    expect([none.list, none.result.last]).toEqual([FILED, null]);
  });
});

describe('whatever a plan says', () => {
  /** Numbers that look random and are the same in each run. */
  const dice = (seed: number) => () => { seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32; return seed / 2 ** 32; };
  const NAMES = ['Online shop', 'Paper work', 'Reports & Exports', '', 'x'.repeat(500), 'shop-web', '<b>Shop</b>', 'NW-12', 'Clinic', 'Billing', 'Tally', 'Clinic: Shop', 'Shop'];

  it.each([['with two clients', busy], ['with a settings file', studio]] as const)('loses nothing and holds every border, %s', async (_whose, make) => {
    const given = make();
    let last: LastList | null = null;
    for (let seed = 1; seed <= 60; seed++) {
      const roll = dice(seed * 7_919);
      const pick = <T>(all: readonly T[]) => all[Math.floor(roll() * all.length)];
      const { result, sorted, rules, work } = await askPlan(given, ({ sent }) => {
        const ids = [...sent.list.flatMap((one) => [one.id, ...Object.keys({ ...one.threads, ...one.repositories, ...one.projects })]), ...sent.groups.flatMap(({ loose }) => Object.keys(loose ?? {}))];
        const groups = [...sent.groups.map(({ id }) => id), 'N1', 'N2', 'G99', ''];
        const workstreams = Array.from({ length: 1 + Math.floor(roll() * 9) }, () => ({ name: pick(NAMES), group: pick(groups), has: [] as string[] }));
        for (const id of ids) if (roll() > 0.3) pick(workstreams).has.push(id);
        return { groups: ['N1', 'N2', pick(groups)].map((id) => ({ id, name: pick(NAMES) })), workstreams };
      }, { last: seed % 3 ? null : last });
      last = result.last;
      expect(held(work, sorted), `answer ${seed}`).toEqual(held(work, rules));
      const names = sorted.workstreams.map(({ name }) => name.toLowerCase());
      expect(new Set(names).size, `names of answer ${seed}: ${names}`).toBe(names.length);
      const at = ({ workstreams }: Sorted) => workstreams.filter(({ group }) => work.apart.has(group)).flatMap(({ threads, places }) => [...threads, ...places.map(({ id }) => id)]).sort();
      expect([...new Set(at(sorted))], `borders of answer ${seed}`).toEqual([...new Set(at(rules))]);
      expect(sorted.groups.filter(({ configured }) => configured).map(({ key, name }) => [key, name])).toEqual(rules.groups.filter(({ configured }) => configured).map(({ key, name }) => [key, name]));
    }
  });
});
