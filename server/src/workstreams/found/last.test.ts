import { describe, expect, it } from 'vitest';
import { askPlan, busy, but, BY_RULES, dataOf, dice, FILED, studio, type Ids } from '../../__tests__/made-up-plan.js';
import { facts, machine, project, row, thread, workspace } from '../../__tests__/made-up-work.js';
import { layOver, type LastList } from './last.js';
import type { Sorted } from './rules.js';
import { atOnce } from './slices.js';

/** Where everything is, and what it is called. */
const shown = ({ workstreams }: Sorted) => workstreams.map(({ name, group, threads, places }) => [name, group, [...threads].sort(), places.map(({ id }) => id).sort()]).sort();
/** A plan that does not answer. */
const silent = async () => ({ ok: false, reason: 'no_room', note: 'Studio Max is out of room, so it did not sort your work.' } as const);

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

  it('lets two rows that became one have the name of either', async () => {
    const { list, inside } = await askPlan(studio(), (ids) => but(ids, [{ name: 'Lisbon trip', group: ids.group('Personal'), has: ids.rows('Taxes 2026', 'Lisbon trip') }]), { last: await first() });
    expect(list.Personal).toEqual(['Lisbon trip']);
    expect(inside('Lisbon trip')).toMatchObject({ namedBy: 'plan', threads: ['Lisbon trip', 'Taxes 2026'] });
  });

  it('gives a new name to a row that is mostly other threads now', async () => {
    const given = studio();
    const { machines: [one] } = given;
    const titles = ['Is the boiler still under warranty?', 'Who can repair the roof?', 'Where do I buy oak boards?', 'What does a new gutter cost?', 'When is the paint dry?', 'How do I seal a window?'];
    const grown = { ...given, machines: [{ ...one, threads: [...one.threads, ...titles.map((title) => thread('home', title, { made: 1 }))] }] };
    const { list } = await askPlan(grown, (ids) => but(ids, [{ name: 'House repairs', group: ids.group('Personal'), has: [ids.row('Lisbon trip'), ...titles.map(ids.thread)] }]), { last: await first() });
    expect(list.Personal).toEqual(['House repairs', 'Taxes 2026']);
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

  it('takes new work in the place of old work for what it is', async () => {
    const given = studio();
    const { machines: [one] } = given;
    const other = { ...given, machines: [{ ...one, threads: [...one.threads.filter(({ title }) => title !== 'Village dentist'), thread('dental', 'Price list', { made: 9 })] }] };
    const { list, inside } = await askPlan(other, () => null, { last: await first(), ask: silent });
    expect(list).toEqual({ ...THEN, 'Studio: Clients': ['Harbour site'], 'Studio: Products': ['Price list', 'Tally'] });
    expect(inside('Price list')).toMatchObject({ namedBy: 'rule', places: ['studio/dental'] });
  });

  it('keeps a group that has one row left', async () => {
    const { result } = await askPlan(busy(), (ids) => but(ids, ['Taxes 2026', 'Lisbon trip'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Family' }]));
    const given = busy();
    const { machines: [one] } = given;
    const { list } = await askPlan({ ...given, machines: [{ ...one, threads: one.threads.filter(({ title }) => title !== 'Lisbon trip') }] }, () => null, { last: result.last, ask: silent });
    expect(list.Family).toEqual(['Taxes 2026']);
  });

  it('keeps what several looks made, also when no single one may do as much', async () => {
    const given = busy();
    const join = (last: LastList | null, name: string, group: string, ...rows: string[]) => askPlan(given, (ids) => but(ids, [{ name, group: ids.group(group), has: ids.rows(...rows) }]), { last });
    const one = await join(null, 'Papers', 'Personal', 'Taxes 2026', 'Lisbon trip', 'Px mobile');
    const two = await join(one.result.last, 'Mixed', 'Northwind', 'Papers', 'Billing', 'Reports', 'Exports');
    const three = await join(two.result.last, 'Everything', 'Northwind', 'Mixed', 'Patient app');
    expect(three.list).toEqual({ Northwind: ['Everything'], Contoso: BY_RULES.Contoso });
    const again = await askPlan(given, () => null, { last: three.result.last, ask: silent });
    expect(shown(again.sorted)).toEqual(shown(three.sorted));
  });

  it('gives the name of a row that stands to no other one', async () => {
    const { inside } = await askPlan(studio(), (ids) => but(ids, [{ name: 'Tooth', group: ids.group('Studio: Clients'), has: [ids.row('Dentist')] }, { name: 'Dentist', group: ids.group('Studio: Clients'), has: [ids.row('Harbour site')] }]), { last: await first() });
    expect(inside('Dentist').threads).toEqual(['Village dentist']);
    expect(inside('Harbour site').threads).toEqual(['Harbour site']);
  });

  it.each([
    ['moved a row of a client', (ids: Ids) => but(ids, ['Newsletter', 'Lisbon trip'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Writing' }]), 'Writing'],
    ['gave the client another name', (ids: Ids) => but(ids, [], [{ id: ids.group('Contoso'), name: 'Retail' }]), 'Retail'],
  ])('holds the border of a client also after it %s', async (_what, say, group) => {
    const { result } = await askPlan(busy(), say);
    const { list, inside } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Apps', group: ids.group('Northwind'), has: ids.rows('Patient app', 'Newsletter') }]), { last: result.last });
    expect(list[group]).toContain('Newsletter');
    expect(inside('Patient app').threads).toEqual(['Northwind: Patient app']);
  });

  it('leaves a thread with the client that its new title names', async () => {
    const { result } = await askPlan(busy(), (ids) => ids.same());
    const given = busy();
    const { machines: [one] } = given;
    const retitled = { ...given, machines: [{ ...one, threads: [...one.threads.filter(({ title }) => !title.startsWith('Contoso')), thread('sw', 'Northwind / Newsletter', { id: 'news', made: 12 })] }] };
    const { list } = await askPlan(retitled, () => null, { last: result.last, ask: silent });
    expect(list.Northwind).toContain('Newsletter');
  });

  it('keeps a row of a client in a group that the person names in a title since then', async () => {
    const { result } = await askPlan(busy(), (ids) => but(ids, ['Newsletter', 'Lisbon trip'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Writing' }]));
    const given = busy();
    const { machines: [one] } = given;
    const { list } = await askPlan({ ...given, machines: [{ ...one, threads: [...one.threads, thread('home', 'Writing / Blog', { made: 9 })] }] }, () => null, { last: result.last, ask: silent });
    expect(list.Writing).toEqual(['Lisbon trip', 'Newsletter']);
  });

  it('lets the plan bring a row back to its client once other work fills it', async () => {
    const { result } = await askPlan(busy(), (ids) => but(ids, ['Newsletter', 'Lisbon trip'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Writing' }]));
    const given = busy();
    const { machines: [one] } = given;
    const grown = { ...given, machines: [{ ...one, threads: [...one.threads, ...['spring', 'summer', 'autumn'].map((name) => thread('sw', `Contoso / Newsletter: ${name}`, { made: 5 }))] }] };
    const { list } = await askPlan(grown, (ids) => but(ids, [{ name: 'Newsletter', group: ids.group('Contoso'), has: [ids.row('Newsletter')] }]), { last: result.last });
    expect(list.Contoso).toEqual(['Newsletter', 'Shop']);
  });

  it('keeps the name of a group too, and lets the plan name one that is new', async () => {
    const given = busy();
    const { machines: [one] } = given;
    const { result: { last }, list: before } = await askPlan(given, (ids) => but(ids, [], [{ id: ids.group('Contoso'), name: 'Retail' }]));
    expect(before.Retail).toEqual(BY_RULES.Contoso);
    const grown = { ...given, machines: [{ ...one, threads: [...one.threads, ...['Menu', 'Rota'].map((name) => thread('home', `Fabrikam / ${name}`, { made: 5 }))] }] };
    const names = (ids: Ids) => [['Retail', 'Shops'], ['Northwind', 'Clinics'], ['Fabrikam', 'Restaurant']].map(([name, now]) => ({ id: ids.group(name), name: now }));
    const { list } = await askPlan(grown, (ids) => but(ids, [], names(ids)), { last });
    expect(list).toEqual({ Personal: BY_RULES.Personal, Northwind: BY_RULES.Northwind, Retail: BY_RULES.Contoso, Restaurant: ['Menu', 'Rota'] });
  });

  it('knows a row and a group by the name that the person reads, when they title new threads with it', async () => {
    const given = busy();
    const { machines: [one] } = given;
    const { result: { last } } = await askPlan(given, (ids) => but(ids, [{ name: 'Online shop', group: ids.group('Contoso'), has: [ids.row('Shop')] }], [{ id: ids.group('Contoso'), name: 'Retail' }]));
    const titles = ['Retail / Garden', 'Retail / Kitchen', 'Retail / Online shop', 'Contoso / Online shop', 'Contoso / Shop: Gift cards'];
    const grown = { ...given, machines: [{ ...one, threads: [...one.threads, ...titles.map((title) => thread('home', title, { made: 5 }))] }] };
    const { list, inside } = await askPlan(grown, () => null, { last, ask: silent });
    expect(list).toEqual({ Personal: BY_RULES.Personal, Northwind: BY_RULES.Northwind, Retail: ['Garden', 'Kitchen', 'Newsletter', 'Online shop'] });
    expect(inside('Online shop').threads).toEqual(['Contoso / Online shop', 'Contoso / Shop', 'Contoso / Shop: Gift cards', 'Retail / Online shop']);
  });

  /** Contoso, which the plan calls "Retail" now. */
  const renamed = async () => {
    const { result: { last }, sorted } = await askPlan(busy(), (ids) => but(ids, [], [{ id: ids.group('Contoso'), name: 'Retail' }]));
    return { last, hidden: new Set([sorted.groups.find(({ name }) => name === 'Retail')!.key]) };
  };
  it('asks first about the rows that the last question had no room for, until none is left', async () => {
    const names = [...'abcdefgh'].flatMap((a) => [...'abcdefghijklmnopqrstuvwxyz'].map((b) => `${a}${b}`));
    const given = facts({ machines: [machine('Studio', names.map((name) => project(name, `${name}-garden`, `northwind/${name}-garden`)), names.map((name, i) =>
      thread(name, `The ${name} garden needs more water than it gets when it does not rain for a whole month`, { made: 9, moved: i / 100 })))] });
    const fresh = ({ work, rules, result: { last } }: Awaited<ReturnType<typeof askPlan>>) => atOnce(layOver(given, work, { sorted: rules, hidden: new Set() }, last!)).fresh;
    const sent = ({ question }: { question: string }) => dataOf(question).list.flatMap(({ threads }) => Object.values(threads!));
    const one = await askPlan(given, (ids) => ids.same());
    expect([sent(one).length < names.length, fresh(one).size]).toEqual([true, names.length - sent(one).length]);
    const two = await askPlan(given, (ids) => ids.same(), { last: one.result.last });
    expect(new Set([...sent(one), ...sent(two)]).size).toBe(names.length);
    expect(fresh(two).size).toBe(0);
  });

  it('sends nothing of a hidden group when new titles make one of the same name', async () => {
    const given = busy();
    const { machines: [studioMac] } = given;
    const grown = { ...given, machines: [{ ...studioMac, threads: [...studioMac.threads, ...['Garden', 'Kitchen'].map((name) => thread('home', `Retail / ${name}`, { made: 9 }))] }] };
    const { question } = await askPlan(grown, (ids) => ids.same(), await renamed());
    expect(JSON.stringify(dataOf(question))).not.toMatch(/contoso|shop|newsletter|retail|garden|kitchen/i);
  });

  it('neither shows nor sends what a title puts into a hidden group, when the plan called another one so', async () => {
    const given = busy();
    const { machines: [one] } = given;
    const { last } = await renamed();
    const grown = { ...given, machines: [{ ...one, threads: [...one.threads, thread('home', 'Retail / Salary talk', { id: 'salary', made: 1 }), thread('home', 'Retail / Exit plan', { made: 1 })] }] };
    const { question, sorted } = await askPlan(grown, (ids) => ids.same(), { last, hidden: new Set(['found:retail']) });
    expect(JSON.stringify(dataOf(question))).not.toMatch(/salary|exit/i);
    expect(sorted.groups.flatMap(({ key }) => sorted.workstreams.flatMap(({ group, threads }) => (group === key && threads.includes('Studio:salary') ? key : [])))).toEqual(['found:retail']);
  });

  it('sends nothing of a group that the person hid, whatever the plan called it since', async () => {
    const { question, list } = await askPlan(busy(), (ids) => ids.same(), await renamed());
    expect(JSON.stringify(dataOf(question))).not.toMatch(/contoso|shop|newsletter|retail/i);
    expect(list.Retail).toEqual(BY_RULES.Contoso);
  });

  it('puts new work of a client into the group where the last answer kept the rest of it', async () => {
    const base = facts({
      machines: [machine('Studio', [project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'), project('s', 'shop', 'contoso/shop')], [
        thread('a', 'Fabrikam: Booking', { made: 20 }), thread('b', 'Fabrikam: Wiki', { made: 20 }), thread('s', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result } = await askPlan(base, (ids) => but(ids, ['Booking', 'Wiki'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const [studioMac] = base.machines;
    const grown = { ...base, machines: [{ ...studioMac, projects: [...studioMac.projects, project('c', 'alerts', 'fl-care/alerts')], threads: [...studioMac.threads, thread('c', 'Fabrikam: Alerts', { made: 2 })] }] };
    const { list, work, rules } = await askPlan(grown, () => null, { last: result.last, ask: silent });
    expect(list).toEqual({ Clinics: ['Alerts', 'Booking', 'Wiki'], Personal: ['Lamps'] });
    const laid = atOnce(layOver(grown, work, { sorted: rules, hidden: new Set() }, result.last!));
    expect(laid.fresh.size).toBeGreaterThan(0);
    // Nothing goes along into the group for the rest.
    const inRest = await askPlan(base, (ids) => but(ids, ['Booking', 'Wiki'].map((name) => ({ name, group: ids.group('Personal'), has: [ids.row(name)] }))));
    const afterRest = await askPlan(grown, () => null, { last: inRest.result.last, ask: silent });
    expect(afterRest.list).toEqual({ Fabrikam: ['Alerts'], Personal: ['Booking', 'Lamps', 'Wiki'] });
  });

  it('moves new work of a hidden client into its hidden plan group, and leaves unowned rows out', async () => {
    const base = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'), project('c', 'billing', 'fl-care/billing'), project('s', 'shop', 'contoso/shop'),
      ], [
        thread('a', 'Booking', { made: 20 }), thread('b', 'Wiki', { made: 20 }), thread('c', 'Billing', { made: 20 }), thread('s', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    // Plan puts all fl-care rows in "Clinics", then the person hides "Clinics".
    const { result } = await askPlan(base, (ids) => but(ids, ['Booking', 'Wiki', 'Billing'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const [studioMac] = base.machines;
    const grown = {
      ...base,
      machines: [{
        ...studioMac,
        projects: [...studioMac.projects, project('d', 'alerts', 'fl-care/alerts')],
        threads: [...studioMac.threads, thread('d', 'Alerts', { made: 2 })],
      }],
    };
    const hidden = new Set(['found:clinics']);
    const { list, question } = await askPlan(grown, () => null, { last: result.last, hidden, ask: silent });
    // New fl-care repo goes into hidden "Clinics", never into a visible "Fl care" group, and nothing of it goes to the plan.
    expect(list).toEqual({ Clinics: ['Alerts', 'Billing', 'Booking', 'Wiki'], Personal: ['Lamps'] });
    expect(question).toBe('');
    // An unowned project sharing a tracker initiative with the hidden client must NOT be swallowed into the hidden group.
    const withUnowned = {
      ...base,
      board: [
        row('plane:planeProjects', 'Clinic Notes', 'Fl care', [['CN-1', 'Write notes']]),
      ],
    };
    const afterUnowned = await askPlan(withUnowned, () => null, { last: result.last, hidden, ask: silent });
    expect(afterUnowned.list.Clinics).not.toContain('Clinic Notes');
  });

  it('never pulls a new row of one client into another client\'s group through a shared tracker group', async () => {
    const base = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'core', 'boiler-shop/core'), project('s', 'shop', 'contoso/shop'),
      ], [
        thread('a', 'Fix A', { by: 'agent', moved: 1, pulls: [['fl-care/app', 1, 'FL-1 one'], ['fl-care/app', 2, 'FL-2 two'], ['fl-care/app', 3, 'FL-3 three']] }),
        thread('b', 'Fix B', { by: 'agent', moved: 1, pulls: [['boiler-shop/core', 1, 'BS-1 one'], ['boiler-shop/core', 2, 'BS-2 two'], ['boiler-shop/core', 3, 'BS-3 three']] }),
        thread('s', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [
        row('linear:linearProjects', 'Alpha', 'Migration', [['FL-1', 'One'], ['FL-2', 'Two'], ['FL-3', 'Three']]),
        row('linear:linearProjects', 'Beta', 'Migration', [['FL-4', 'Four']]),
        row('linear:linearProjects', 'Gamma', 'Migration', [['BS-1', 'One'], ['BS-2', 'Two'], ['BS-3', 'Three']]),
      ],
    });
    const { result } = await askPlan(base, (ids) => but(ids, [
      { name: 'Alpha', group: 'N1', has: [ids.row('Alpha')] },
      { name: 'Beta', group: 'N1', has: [ids.row('Beta')] },
      { name: 'Gamma', group: 'N2', has: [ids.row('Gamma')] },
    ], [{ id: 'N1', name: 'Clinics' }, { id: 'N2', name: 'Retail' }]));
    // A new boiler-shop project arrives in the shared "Migration" initiative beside a new fl-care project.
    const grown = {
      ...base,
      board: [
        ...base.board,
        row('linear:linearProjects', 'Delta', 'Migration', [['BS-4', 'Four']]),
        row('linear:linearProjects', 'Epsilon', 'Migration', [['FL-5', 'Five']]),
      ],
    };
    const { list } = await askPlan(grown, () => null, { last: result.last, ask: silent });
    expect(list.Clinics).toEqual(['Alpha', 'Beta', 'Epsilon']);
    expect(list.Clinics).not.toContain('Delta');
  });

  it('keeps Website 2 as Website 2 on plan layOver and numbers a fourth Website as Website 3', async () => {
    const linearAt = (ws: string, title: string, key: string) => {
      const one = row('linear:linearProjects', title, null, [[key, 'Do it']], 'acme');
      return { ...one, id: `acme:linear:linearProjects:${ws}`, issues: one.issues.map((issue) => ({ ...issue, url: `https://linear.app/${ws}/issue/${key}` })) };
    };
    const given = facts({
      ownWorkspaces: true,
      workspaces: [workspace('acme', 'Acme', { trackerSources: ['linear'], fallback: true })],
      board: [
        linearAt('ws-a', 'Website', 'AA-1'),
        linearAt('ws-b', 'Website', 'BB-1'),
        linearAt('ws-c', 'Website', 'CC-1'),
      ],
    });
    const first = await askPlan(given, (ids) => ids.same());
    expect(first.list.Acme).toEqual(['Website', 'Website 2', 'Website in Linear']);
    // Laying that answer over again must keep "Website 2" (never "Website 2 2").
    const second = await askPlan(given, () => null, { last: first.result.last, ask: silent });
    expect(second.list.Acme).toEqual(['Website', 'Website 2', 'Website in Linear']);
    // A fourth Website arriving becomes "Website 3" (never "Website 2 2").
    const grown = { ...given, board: [...given.board, linearAt('ws-d', 'Website', 'DD-1')] };
    const third = await askPlan(grown, () => null, { last: first.result.last, ask: silent });
    expect(third.list.Acme).toEqual(['Website', 'Website 2', 'Website 3', 'Website in Linear']);
  });

  it.each([['with two clients', busy], ['with a settings file', studio]] as const)('gives the same list again when nobody answers, %s', async (_whose, make) => {
    const given = make();
    for (let seed = 1; seed <= 12; seed++) {
      const roll = dice(seed * 7_919);
      const pick = <T>(all: readonly T[]) => all[Math.floor(roll() * all.length)];
      let last: LastList | null = null;
      for (let look = 1; look <= 3; look++) {
        // Two rows in one, a row with another name, one in another group, and a thread in another row.
        const { result, sorted } = await askPlan(given, (ids) => {
          const { groups, workstreams } = ids.same();
          const [one, other, named, moved, taker] = Array.from({ length: 5 }, () => pick(workstreams));
          const thread = pick(ids.sent.list.flatMap(({ threads }) => Object.keys(threads ?? {})));
          if (one !== other) one.has.push(...other.has.splice(0));
          named.name = `${pick(['Blue', 'Green', 'Red'])} ${pick(['garden', 'house', 'boat'])}`;
          moved.group = pick(ids.sent.groups).id;
          if (thread) taker.has.push(thread);
          return { groups, workstreams };
        }, { last });
        last = JSON.parse(JSON.stringify(result.last)) as LastList;
        const again = await askPlan(given, () => null, { last, ask: silent });
        expect(shown(again.sorted), `answer ${seed}, look ${look}`).toEqual(shown(sorted));
      }
    }
  });
});
