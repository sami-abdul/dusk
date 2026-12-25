import { describe, expect, it } from 'vitest';
import { askPlan, busy, but, BY_RULES, dataOf, dice, FILED, studio, type Ids } from '../../__tests__/made-up-plan.js';
import { facts, machine, project, row, thread, workspace } from '../../__tests__/made-up-work.js';
import { layOver, type LastList } from './last.js';
import { Owners } from './owners.js';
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
    const hidden = new Set([result.last!.groups.find(({ name }) => name === 'Clinics')!.key]);
    const { list, question } = await askPlan(grown, () => null, { last: result.last, hidden });
    // New fl-care repo goes into hidden "Clinics", never into a visible "Fl care" group, and nothing of it goes to the plan.
    expect(list).toEqual({ Clinics: ['Alerts', 'Billing', 'Booking', 'Wiki'], Personal: ['Lamps'] });
    expect(question).not.toContain('Alerts');
    expect(question).not.toContain('fl-care');
    // An unowned project in a shared tracker must NOT be swallowed into the hidden group.
    const withUnowned = {
      ...base,
      board: [
        row('plane:planeProjects', 'Clinic Notes', null, [['CN-1', 'Write notes']]),
      ],
    };
    const afterUnowned = await askPlan(withUnowned, () => null, { last: result.last, hidden, ask: silent });
    expect(afterUnowned.list.Clinics).not.toContain('Clinic Notes');
  });

  it('keeps a hidden client row joined to a shared-tracker project with under three PRs inside its hidden group', async () => {
    const base = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'), project('c', 'billing', 'fl-care/billing'), project('e', 'fl-care', 'fl-care/fl-care'), project('s', 'shop', 'contoso/shop'),
      ], [
        thread('a', 'Booking', { made: 20 }), thread('b', 'Wiki', { made: 20 }), thread('c', 'Billing', { made: 20 }),
        thread('e', 'Why is it so slow?', { id: 'fl-loose', made: 1 }),
        thread('s', 'Shop', { made: 20, pinned: true, pulls: [['contoso/shop', 1, 'CS-1 a'], ['contoso/shop', 2, 'CS-2 b'], ['contoso/shop', 3, 'CS-3 c']] }),
      ])],
      board: [row('plane:planeProjects', 'Shop', null, [['CS-1', 'One'], ['CS-2', 'Two'], ['CS-3', 'Three']])],
    });
    const { result } = await askPlan(base, (ids) => but(ids, ['Booking', 'Wiki', 'Billing'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const [studioMac] = base.machines;
    // New fl-care repo + shared-tracker project tied by only 1 PR: ownerOf is null (< 3 PRs), yet areOne is true.
    const grown = {
      ...base,
      machines: [{
        ...studioMac,
        projects: [...studioMac.projects, project('d', 'alerts', 'fl-care/alerts')],
        threads: [...studioMac.threads, thread('d', 'Alerts', { made: 2, pulls: [['fl-care/alerts', 1, 'AL-1 Add alerts', 'fix/al-1']] })],
      }],
      board: [...base.board, row('plane:planeProjects', 'Alerts', null, [['AL-1', 'Add alerts'], ['AL-2', 'Send alerts']])],
    };
    const clinicsKey = result.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const hidden = new Set([clinicsKey]);
    const afterHidden = await askPlan(grown, () => null, { last: result.last, hidden });
    const alerts = afterHidden.rules.workstreams.find(({ name }) => name === 'Alerts')!;
    expect(new Owners(grown, afterHidden.work).ownerOf(alerts)).toBeNull();
    expect(afterHidden.list).toEqual({ Clinics: ['Alerts', 'Billing', 'Booking', 'Wiki'], Personal: ['Shop'] });
    expect(afterHidden.sorted.groups.find(({ key }) => key === clinicsKey)!.threads).toEqual(['Studio:fl-loose']);
    expect(afterHidden.question).not.toContain('Alerts');
    expect(afterHidden.question).not.toContain('fl-care');
    // A project nobody is known for in the same shared tracker still stays out of hidden Clinics.
    const withUnowned = { ...grown, board: [...grown.board, row('plane:planeProjects', 'Side notes', null, [['SN-1', 'Jot it down']])] };
    const afterUnowned = await askPlan(withUnowned, () => null, { last: result.last, hidden, ask: silent });
    expect(afterUnowned.list.Clinics).not.toContain('Side notes');
    // With nothing hidden, Alerts still joins Clinics cleanly and visible rows stay intact.
    const afterVisible = await askPlan(grown, () => null, { last: result.last, ask: silent });
    expect(afterVisible.list).toEqual({ Clinics: ['Alerts', 'Billing', 'Booking', 'Wiki'], Personal: ['Shop'] });
  });

  it('sends a refused row in a shared tracker group to its own owner\'s old group, hidden or visible', async () => {
    const base = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'core', 'boiler-shop/core'), project('s', 'shop', 'contoso/shop'),
      ], [
        thread('a', 'App', { made: 20, pulls: [['fl-care/app', 1, 'FL-1 one'], ['fl-care/app', 2, 'FL-2 two'], ['fl-care/app', 3, 'FL-3 three']] }),
        thread('b', 'Core', { made: 20, pulls: [['boiler-shop/core', 1, 'BS-1 one'], ['boiler-shop/core', 2, 'BS-2 two'], ['boiler-shop/core', 3, 'BS-3 three']] }),
        thread('s', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [
        row('linear:linearProjects', 'App', null, [['FL-1', 'One'], ['FL-2', 'Two'], ['FL-3', 'Three']]),
        row('linear:linearProjects', 'Core', null, [['BS-1', 'One'], ['BS-2', 'Two'], ['BS-3', 'Three']]),
        row('linear:linearProjects', 'Alpha', 'Migration', [['FL-4', 'Four']]),
        row('linear:linearProjects', 'Beta', 'Migration', [['FL-5', 'Five']]),
        row('linear:linearProjects', 'Gamma', 'Migration', [['BS-4', 'Four']]),
      ],
    });
    const { result } = await askPlan(base, (ids) => but(ids, [
      { name: 'App', group: 'N1', has: [ids.row('App')] },
      { name: 'Alpha', group: 'N1', has: [ids.row('Alpha')] },
      { name: 'Beta', group: 'N1', has: [ids.row('Beta')] },
      { name: 'Gamma', group: 'N2', has: [ids.row('Gamma')] },
      { name: 'Core', group: 'N2', has: [ids.row('Core')] },
    ], [{ id: 'N1', name: 'Clinics' }, { id: 'N2', name: 'Retail' }]));
    // A new boiler-shop project arrives in the shared "Migration" initiative beside a new fl-care project.
    const grown = {
      ...base,
      board: [
        ...base.board,
        row('linear:linearProjects', 'Delta', 'Migration', [['BS-5', 'Five']]),
        row('linear:linearProjects', 'Epsilon', 'Migration', [['FL-6', 'Six']]),
      ],
    };
    // With Retail visible: Delta joins Retail (no second group "Migration"), Epsilon joins Clinics.
    const visible = await askPlan(grown, () => null, { last: result.last, ask: silent });
    expect(visible.rules.workstreams.filter(({ group }) => group === 'found:migration').map(({ name }) => name).sort()).toEqual(['Alpha', 'App', 'Beta', 'Core', 'Delta', 'Epsilon', 'Gamma']);
    expect(visible.list).toEqual({ Clinics: ['Alpha', 'App', 'Beta', 'Epsilon'], Retail: ['Core', 'Delta', 'Gamma'], Personal: ['Lamps'] });
    // With Retail hidden: Delta joins hidden Retail (never leaks into a visible "Migration" group or Clinics).
    const retailKey = result.last!.groups.find(({ name }) => name === 'Retail')!.key;
    const hidden = await askPlan(grown, () => null, { last: result.last, hidden: new Set([retailKey]) });
    expect(hidden.list).toEqual({ Clinics: ['Alpha', 'App', 'Beta', 'Epsilon'], Retail: ['Core', 'Delta', 'Gamma'], Personal: ['Lamps'] });
    expect(hidden.question).not.toContain('Delta');

    // Even when "Migration" stays in the last list (plan left a row there), a hidden owner's new project still goes to its hidden group.
    const keptMigration = { ...base, board: [...base.board, row('linear:linearProjects', 'Shared notes', 'Migration', [['SN-1', 'Jot down']])] };
    const { result: kept } = await askPlan(keptMigration, (ids) => but(ids, [
      { name: 'App', group: 'N1', has: [ids.row('App')] },
      { name: 'Alpha', group: 'N1', has: [ids.row('Alpha')] },
      { name: 'Beta', group: 'N1', has: [ids.row('Beta')] },
      { name: 'Gamma', group: 'N2', has: [ids.row('Gamma')] },
      { name: 'Core', group: 'N2', has: [ids.row('Core')] },
      { name: 'Shared notes', group: ids.group('Migration'), has: [ids.row('Shared notes')] },
    ], [{ id: 'N1', name: 'Clinics' }, { id: 'N2', name: 'Retail' }]));
    expect(kept.last!.groups.some(({ key }) => key === 'found:migration')).toBe(true);
    const grownKept = { ...keptMigration, board: [...keptMigration.board, row('linear:linearProjects', 'Delta', 'Migration', [['BS-5', 'Five']])] };
    const retailKept = kept.last!.groups.find(({ name }) => name === 'Retail')!.key;
    const afterKept = await askPlan(grownKept, () => null, { last: kept.last, hidden: new Set([retailKept]) });
    expect(afterKept.list.Retail).toEqual(['Core', 'Delta', 'Gamma']);
    expect(afterKept.list.Migration).toEqual(['Shared notes']);
    expect(afterKept.question).not.toContain('Delta');
    // Even when BOTH Migration and Retail are hidden, Delta joins Retail (where boiler-shop's rows live) instead of staying split in Migration.
    const migrationKept = kept.last!.groups.find(({ name }) => name === 'Migration')!.key;
    const bothHidden = await askPlan(grownKept, () => null, { last: kept.last, hidden: new Set([migrationKept, retailKept]) });
    expect(bothHidden.list.Retail).toEqual(['Core', 'Delta', 'Gamma']);
    expect(bothHidden.list.Migration).toEqual(['Shared notes']);
    expect(bothHidden.question).not.toContain('Delta');
  });

  it('hides new rows and loose threads of a fully hidden owner even across ties, finished rows, and Personal, unless filed by the person', async () => {
    // Finding 1b: two rows in hidden Old shop and two in hidden New shop (no strict majority) still hide new Contoso work.
    const names = ['carts', 'orders', 'catalog', 'search'] as const;
    const split = facts({
      machines: [machine('Studio', [
        ...names.map((name) => project(name, name, `contoso/${name}`)), project('f', 'app', 'fl-care/app'),
      ], [
        ...names.map((name) => thread(name, name, { made: 20 })),
        thread('f', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result: splitRes } = await askPlan(split, (ids) => but(ids, [
      ...['Carts', 'Orders'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })),
      ...['Catalog', 'Search'].map((name) => ({ name, group: 'N2', has: [ids.row(name)] })),
    ], [{ id: 'N1', name: 'Old shop' }, { id: 'N2', name: 'New shop' }]));
    const [splitMac] = split.machines;
    const splitGrown = {
      ...split,
      machines: [{ ...splitMac, projects: [...splitMac.projects, project('ret', 'returns', 'contoso/returns')], threads: [...splitMac.threads, thread('ret', 'Returns', { made: 2 })] }],
    };
    const bothHidden = new Set(splitRes.last!.groups.filter(({ name }) => name === 'Old shop' || name === 'New shop').map(({ key }) => key));
    const afterTie = await askPlan(splitGrown, () => null, { last: splitRes.last, hidden: bothHidden });
    expect(afterTie.list.Contoso).toBeUndefined();
    expect([...(afterTie.list['Old shop'] ?? []), ...(afterTie.list['New shop'] ?? [])].sort()).toEqual(['Carts', 'Catalog', 'Orders', 'Returns', 'Search']);
    expect(afterTie.question).not.toContain('Returns');
    expect(afterTie.question).not.toContain('contoso');
    // With nothing hidden, a 2-to-2 tie keeps Returns in Contoso.
    const tieVisible = await askPlan(splitGrown, () => null, { last: splitRes.last, ask: silent });
    expect(tieVisible.list.Contoso).toEqual(['Returns']);

    // Finding 2: hidden plan group "Clinics" shrinks to 1 open row (so rules drop new repo and loose thread into Personal).
    const base = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'), project('c', 'billing', 'fl-care/billing'), project('e', 'fl-care', 'fl-care/fl-care'),
        project('s1', 'shop', 'contoso/shop'), project('s2', 'site', 'contoso/site'),
      ], [
        thread('a', 'Booking', { made: 20 }), thread('b', 'Wiki', { made: 20 }), thread('c', 'Billing', { made: 20 }),
        thread('e', 'Why is it so slow?', { id: 'fl-loose', made: 1 }),
        thread('s1', 'Contoso: Shop', { made: 20 }), thread('s2', 'Contoso: Site', { made: 20 }),
      ])],
    });
    const { result: clinicRes } = await askPlan(base, (ids) => but(ids, ['Booking', 'Wiki', 'Billing'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const clinicsKey = clinicRes.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const [baseMac] = base.machines;
    const shrunk = {
      ...base,
      machines: [{
        ...baseMac,
        projects: [...baseMac.projects, project('d', 'alerts', 'fl-care/alerts')],
        threads: [
          thread('a', 'Booking', { made: 20, moved: 1, settled: true }),
          thread('b', 'Wiki', { made: 20, moved: 1, settled: true }),
          thread('c', 'Billing', { made: 20 }),
          thread('d', 'Alerts', { made: 2 }),
          thread('e', 'Why is it so slow?', { id: 'fl-loose', made: 1 }),
          thread('s1', 'Contoso: Shop', { made: 20 }), thread('s2', 'Contoso: Site', { made: 20 }),
        ],
      }],
    };
    const afterShrunk = await askPlan(shrunk, () => null, { last: clinicRes.last, hidden: new Set([clinicsKey]) });
    expect(afterShrunk.rules.workstreams.find(({ name }) => name === 'Alerts')!.group).toBe('personal');
    expect(afterShrunk.list).toEqual({ Clinics: ['Alerts', 'Billing'], Contoso: ['Shop', 'Site'] });
    expect(afterShrunk.sorted.groups.find(({ key }) => key === clinicsKey)!.threads).toEqual(['Studio:fl-loose']);
    expect(afterShrunk.sorted.groups.find(({ name }) => name === 'Personal')?.threads ?? []).toEqual([]);
    expect(afterShrunk.sorted.homes.get('repository:github.com/fl-care/fl-care')).toBe(clinicsKey);
    expect(afterShrunk.question).not.toContain('Alerts');
    expect(afterShrunk.question).not.toContain('fl-care');
    expect(afterShrunk.question).not.toContain('Why is it so slow?');
    // With nothing hidden, Alerts stays in Personal (no visible row changes group).
    const shrunkVisible = await askPlan(shrunk, () => null, { last: clinicRes.last, ask: silent });
    expect(shrunkVisible.list.Personal).toEqual(['Alerts']);
    // When all rows of hidden Clinics finish (0 active rows left), the loose thread still stays in hidden Clinics.
    const allFinished = {
      ...base,
      machines: [{
        ...baseMac,
        threads: [
          thread('a', 'Booking', { made: 20, moved: 1, settled: true }),
          thread('b', 'Wiki', { made: 20, moved: 1, settled: true }),
          thread('c', 'Billing', { made: 20, moved: 1, settled: true }),
          thread('e', 'Why is it so slow?', { id: 'fl-loose', made: 1 }),
          thread('s1', 'Contoso: Shop', { made: 20 }), thread('s2', 'Contoso: Site', { made: 20 }),
        ],
      }],
    };
    const afterDone = await askPlan(allFinished, () => null, { last: clinicRes.last, hidden: new Set([clinicsKey]) });
    expect(afterDone.sorted.groups.find(({ key }) => key === clinicsKey)!.threads).toEqual(['Studio:fl-loose']);
    expect(afterDone.sorted.groups.find(({ name }) => name === 'Personal')?.threads ?? []).toEqual([]);
    expect(afterDone.question).not.toContain('Why is it so slow?');
    expect(afterDone.question).not.toContain('fl-care');
    // Unless the person explicitly filed the new row into a visible group themselves.
    const filedOut = {
      ...shrunk,
      machines: [{
        ...shrunk.machines[0],
        threads: shrunk.machines[0].threads.map((t) => (t.title === 'Alerts' ? { ...t, group: 'Hobby' } : t)),
      }],
    };
    const afterFiled = await askPlan(filedOut, () => null, { last: clinicRes.last, hidden: new Set([clinicsKey]), ask: silent });
    expect(afterFiled.list.Hobby).toEqual(['Alerts']);

    // Finding 7: even after all Clinics rows finish and a plan sorts unrelated visible work (twice), later fl-care/alerts still goes into hidden Clinics.
    const withVisibleNew = {
      ...allFinished,
      machines: [{
        ...allFinished.machines[0],
        projects: [...allFinished.machines[0].projects, project('s3', 'returns', 'contoso/returns')],
        threads: [...allFinished.machines[0].threads, thread('s3', 'Contoso: Returns', { made: 2 })],
      }],
    };
    const afterAnswer1 = await askPlan(withVisibleNew, (ids) => ids.same(), { last: clinicRes.last, hidden: new Set([clinicsKey]) });
    expect(afterAnswer1.result.plan).not.toBeNull();
    expect(afterAnswer1.result.last!.workstreams.some(({ group }) => group === clinicsKey)).toBe(false);
    expect(afterAnswer1.result.last!.hiddenOwners?.some(({ key, owners }) => key === clinicsKey && owners['fl-care'] === 3)).toBe(true);
    const withVisibleNew2 = {
      ...withVisibleNew,
      machines: [{
        ...withVisibleNew.machines[0],
        projects: [...withVisibleNew.machines[0].projects, project('s4', 'checkout', 'contoso/checkout')],
        threads: [...withVisibleNew.machines[0].threads, thread('s4', 'Contoso: Checkout', { made: 1 })],
      }],
    };
    const afterAnswer2 = await askPlan(withVisibleNew2, (ids) => ids.same(), { last: afterAnswer1.result.last, hidden: new Set([clinicsKey]) });
    expect(afterAnswer2.result.plan).not.toBeNull();
    const alertsLater = {
      ...withVisibleNew2,
      machines: [{
        ...withVisibleNew2.machines[0],
        projects: [...withVisibleNew2.machines[0].projects, project('d', 'alerts', 'fl-care/alerts')],
        threads: [...withVisibleNew2.machines[0].threads, thread('d', 'Alerts', { made: 1 })],
      }],
    };
    const afterAlertsHidden = await askPlan(alertsLater, () => null, { last: afterAnswer2.result.last, hidden: new Set([clinicsKey]) });
    expect(afterAlertsHidden.list.Clinics).toEqual(['Alerts']);
    expect(afterAlertsHidden.list.Personal).toBeUndefined();
    expect(afterAlertsHidden.question).not.toContain('Alerts');
    expect(afterAlertsHidden.question).not.toContain('fl-care');
    // When Clinics is un-hidden again, Alerts stays visible where the rules put it.
    const afterAlertsShown = await askPlan(alertsLater, () => null, { last: afterAnswer2.result.last, hidden: new Set(), ask: silent });
    expect(afterAlertsShown.list.Personal).toEqual(['Alerts']);
    expect(afterAlertsShown.list.Clinics).toBeUndefined();
  });

  it('never hides unowned trackers, repo-slug false matches, mixed-PR loose threads, or threads explicitly filed in Personal', async () => {
    // 1. Only fl-care as external account, hidden in Clinics: an unowned Plane project "Garden beds" stays visible (no findLeft hiding).
    const singleAccount = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'), project('c', 'billing', 'fl-care/billing'), project('x', 'lamps', 'danareyes/lamps'),
      ], [
        thread('a', 'Booking', { made: 20 }), thread('b', 'Wiki', { made: 20 }), thread('c', 'Billing', { made: 20 }), thread('x', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result: singleRes } = await askPlan(singleAccount, (ids) => but(ids, ['Booking', 'Wiki', 'Billing'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const singleClinics = singleRes.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const withGarden = { ...singleAccount, board: [row('plane:planeProjects', 'Garden beds', null, [['GB-1', 'Plant herbs']])] };
    const afterGarden = await askPlan(withGarden, () => null, { last: singleRes.last, hidden: new Set([singleClinics]) });
    expect(afterGarden.list.Clinics).toEqual(['Billing', 'Booking', 'Wiki']);
    expect(afterGarden.list.Personal).toEqual(['Garden beds', 'Lamps']);
    expect(afterGarden.question).toContain('Garden beds');

    // 2. fl-care/contoso-export in hidden Clinics must not swallow the first Contoso row in contoso/returns.
    const slugBase = facts({
      machines: [machine('Studio', [
        project('e', 'contoso-export', 'fl-care/contoso-export'), project('b', 'billing', 'fl-care/billing'), project('x', 'lamps', 'danareyes/lamps'),
      ], [
        thread('e', 'Export', { made: 20 }), thread('b', 'Billing', { made: 20 }), thread('x', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result: slugRes } = await askPlan(slugBase, (ids) => but(ids, ['Export', 'Billing'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const slugClinics = slugRes.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const [slugMac] = slugBase.machines;
    const withReturns = {
      ...slugBase,
      machines: [{ ...slugMac, projects: [...slugMac.projects, project('r', 'returns', 'contoso/returns')], threads: [...slugMac.threads, thread('r', 'Returns', { made: 2, pinned: true })] }],
    };
    const afterReturns = await askPlan(withReturns, () => null, { last: slugRes.last, hidden: new Set([slugClinics]) });
    expect(afterReturns.list.Clinics).toEqual(['Billing', 'Export']);
    expect(afterReturns.list.Work).toEqual(['Lamps', 'Returns']);
    expect(afterReturns.question).toContain('Returns');

    // 3. Loose thread in a shared folder with PRs in BOTH fl-care/app and contoso/shop stays visible (not hidden in Clinics).
    const [singleMac] = singleAccount.machines;
    const withMixedLoose = {
      ...singleAccount,
      machines: [{
        ...singleMac,
        projects: [...singleMac.projects, project('s', 'shop', 'contoso/shop'), project('misc', 'projects')],
        threads: [...singleMac.threads, thread('misc', 'Why is this slow?', { id: 'mixed-loose', made: 1, pulls: [['fl-care/app', 1, 'Speed'], ['contoso/shop', 1, 'Sync']] })],
      }],
    };
    const afterMixedLoose = await askPlan(withMixedLoose, () => null, { last: singleRes.last, hidden: new Set([singleClinics]), ask: silent });
    expect(afterMixedLoose.sorted.groups.find(({ key }) => key === singleClinics)!.threads).toEqual([]);
    expect(afterMixedLoose.sorted.groups.find(({ name }) => name === 'Personal')!.threads).toEqual(['Studio:mixed-loose']);

    // 4. Loose thread with only the fl-care PR, explicitly filed in built-in Personal in T3, stays in Personal; without that filing it goes to hidden Clinics.
    const withFiledPersonal = {
      ...singleAccount,
      machines: [{
        ...singleMac,
        projects: [...singleMac.projects, project('misc', 'projects')],
        threads: [...singleMac.threads, thread('misc', 'Why is this slow?', { id: 'filed-personal', made: 1, group: 'Personal', pulls: [['fl-care/app', 1, 'Speed']] })],
      }],
    };
    const afterFiledPersonal = await askPlan(withFiledPersonal, () => null, { last: singleRes.last, hidden: new Set([singleClinics]), ask: silent });
    expect(afterFiledPersonal.sorted.groups.find(({ name }) => name === 'Personal')!.threads).toEqual(['Studio:filed-personal']);
    expect(afterFiledPersonal.sorted.groups.find(({ key }) => key === singleClinics)!.threads).toEqual([]);
    const withUnfiledLoose = {
      ...singleAccount,
      machines: [{
        ...singleMac,
        projects: [...singleMac.projects, project('misc', 'projects')],
        threads: [...singleMac.threads, thread('misc', 'Why is this slow?', { id: 'unfiled-loose', made: 1, pulls: [['fl-care/app', 1, 'Speed']] })],
      }],
    };
    const afterUnfiledLoose = await askPlan(withUnfiledLoose, () => null, { last: singleRes.last, hidden: new Set([singleClinics]), ask: silent });
    expect(afterUnfiledLoose.sorted.groups.find(({ key }) => key === singleClinics)!.threads).toEqual(['Studio:unfiled-loose']);
    expect(afterUnfiledLoose.sorted.groups.find(({ name }) => name === 'Personal')?.threads ?? []).toEqual([]);

    // 5. Explicit settings choice for Personal keeps a place in Personal, and an isolated hidden workspace never pulls in or gives away rows across its border.
    const isoBase = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('secret', 'Secret', { githubOrgs: ['fl-care'], isolated: true }),
        workspace('home', 'Personal', { githubRepos: ['danareyes/shared'], fallback: true }),
      ],
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'), project('sh', 'shared', 'danareyes/shared'),
      ], [
        thread('a', 'Booking', { made: 20 }), thread('b', 'Wiki', { made: 20 }),
      ])],
    });
    const { result: isoRes } = await askPlan(isoBase, (ids) => ids.same());
    const [isoMac] = isoBase.machines;
    const withLooseOutside = {
      ...isoBase,
      machines: [{ ...isoMac, threads: [...isoMac.threads, thread('sh', 'Why is this slow?', { id: 'outside-loose', made: 1, pulls: [['fl-care/app', 1, 'Speed']] })] }],
    };
    const afterIso = await askPlan(withLooseOutside, () => null, { last: isoRes.last, hidden: new Set(['secret']), ask: silent });
    expect(afterIso.list.Secret).toEqual(['Booking', 'Wiki']);
    expect(afterIso.list.Personal).toEqual(['Shared']);
    expect(afterIso.sorted.groups.find(({ key }) => key === 'secret')?.threads ?? []).toEqual([]);
    // Also a new row in a hidden isolated workspace stays put even when all old rows of its owner stand in another hidden group.
    const isoLeaveBase = facts({
      ownWorkspaces: true,
      workspaces: [
        workspace('secret', 'Secret', { githubRepos: ['fl-care/vault'], isolated: true }),
        workspace('home', 'Personal', { fallback: true }),
      ],
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'),
      ], [
        thread('a', 'Booking', { made: 20 }), thread('b', 'Wiki', { made: 20 }),
      ])],
    });
    const { result: isoLeaveRes } = await askPlan(isoLeaveBase, (ids) => but(ids, ['Booking', 'Wiki'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const isoClinics = isoLeaveRes.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const [isoLeaveMac] = isoLeaveBase.machines;
    const withVault = {
      ...isoLeaveBase,
      machines: [{ ...isoLeaveMac, projects: [...isoLeaveMac.projects, project('v', 'vault', 'fl-care/vault')], threads: [...isoLeaveMac.threads, thread('v', 'Vault', { made: 2 })] }],
    };
    const afterIsoLeave = await askPlan(withVault, () => null, { last: isoLeaveRes.last, hidden: new Set(['secret', isoClinics]), ask: silent });
    expect(afterIsoLeave.list.Secret).toEqual(['Vault']);
    expect(afterIsoLeave.list.Clinics).toEqual(['Booking', 'Wiki']);

    // 6. A kind-of-work prefix ("Launch:") never pulls a private thread into a hidden client group.
    const launchBase = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'billing', 'fl-care/billing'), project('w', 'wiki', 'fl-care/wiki'), project('x', 'lamps', 'danareyes/lamps'),
      ], [
        thread('a', 'Launch: Booking', { made: 20 }), thread('b', 'Launch: Billing', { made: 20 }), thread('w', 'Wiki', { made: 20 }), thread('x', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result: launchRes } = await askPlan(launchBase, (ids) => but(ids, ['Billing', 'Booking', 'Wiki'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const launchClinics = launchRes.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const [launchMac] = launchBase.machines;
    const withGardenLaunch = {
      ...launchBase,
      machines: [{ ...launchMac, projects: [...launchMac.projects, project('misc', 'projects')], threads: [...launchMac.threads, thread('misc', 'Launch: Garden site', { made: 2 })] }],
    };
    const afterGardenLaunch = await askPlan(withGardenLaunch, () => null, { last: launchRes.last, hidden: new Set([launchClinics]) });
    expect(afterGardenLaunch.list.Clinics).toEqual(['Billing', 'Booking', 'Wiki']);
    expect(afterGardenLaunch.list.Personal).toEqual(['Garden site', 'Lamps']);

    // 6b. Status/time prefixes ("Urgent:", "Blocked:", etc.) never pull a private thread into a hidden client group either.
    const urgentBase = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'billing', 'fl-care/billing'), project('w', 'wiki', 'fl-care/wiki'), project('x', 'lamps', 'danareyes/lamps'),
      ], [
        thread('a', 'Urgent: Booking', { made: 20 }), thread('b', 'Urgent: Billing', { made: 20 }), thread('w', 'Wiki', { made: 20 }), thread('x', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result: urgentRes } = await askPlan(urgentBase, (ids) => but(ids, ['Billing', 'Booking', 'Wiki'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const urgentClinics = urgentRes.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const [urgentMac] = urgentBase.machines;
    const withGardenUrgent = {
      ...urgentBase,
      machines: [{ ...urgentMac, projects: [...urgentMac.projects, project('misc', 'projects')], threads: [...urgentMac.threads, thread('misc', 'Urgent: Garden site', { made: 2 })] }],
    };
    const afterGardenUrgent = await askPlan(withGardenUrgent, () => null, { last: urgentRes.last, hidden: new Set([urgentClinics]) });
    expect(afterGardenUrgent.list.Clinics).toEqual(['Billing', 'Booking', 'Wiki']);
    expect(afterGardenUrgent.list.Urgent).toEqual(['Garden site']);
    expect(afterGardenUrgent.question).toContain('Garden site');

    // 7. An unowned loose thread filed in visible T3 group "Rollout" stays visible when the group's only row moves into hidden "Retail".
    const rolloutBase = facts({
      machines: [machine('Studio', [
        project('b', 'core', 'boiler-shop/core'), project('x', 'lamps', 'danareyes/lamps'), project('misc', 'projects'),
      ], [
        thread('b', 'Core', { made: 20, pulls: [['boiler-shop/core', 1, 'BS-1 one'], ['boiler-shop/core', 2, 'BS-2 two'], ['boiler-shop/core', 3, 'BS-3 three']] }),
        thread('x', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [
        row('linear:linearProjects', 'Core', null, [['BS-1', 'One'], ['BS-2', 'Two'], ['BS-3', 'Three']]),
        row('linear:linearProjects', 'Gamma', 'Migration', [['BS-4', 'Four']]),
      ],
    });
    const { result: rolloutRes } = await askPlan(rolloutBase, (ids) => but(ids, ['Core', 'Gamma'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Retail' }]));
    const retailRollout = rolloutRes.last!.groups.find(({ name }) => name === 'Retail')!.key;
    const [rolloutMac] = rolloutBase.machines;
    const withRollout = {
      ...rolloutBase,
      machines: [{ ...rolloutMac, threads: [...rolloutMac.threads, thread('misc', 'Why is this slow?', { id: 'rollout-loose', made: 1, group: 'Rollout' })] }],
      board: [...rolloutBase.board, row('linear:linearProjects', 'Delta', 'Rollout', [['BS-5', 'Five']])],
    };
    const afterRollout = await askPlan(withRollout, () => null, { last: rolloutRes.last, hidden: new Set([retailRollout]) });
    expect(afterRollout.list.Retail).toEqual(['Core', 'Delta', 'Gamma']);
    expect(afterRollout.sorted.groups.find(({ key }) => key === retailRollout)!.threads).toEqual([]);
    expect(afterRollout.sorted.groups.find(({ name }) => name === 'Rollout')!.threads).toEqual(['Studio:rollout-loose']);

    // 8. A settings-file threadTitlePatterns match for Personal ("family") counts as filing and stays in Personal, while an unmatching thread goes to hidden Clinics.
    const patBase = facts({
      ownWorkspaces: true,
      workspaces: [workspace('home', 'Personal', { threadTitlePatterns: ['family'], fallback: true })],
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('b', 'wiki', 'fl-care/wiki'), project('e', 'fl-care', 'fl-care/fl-care'),
      ], [
        thread('a', 'Booking', { made: 20 }), thread('b', 'Wiki', { made: 20 }),
      ])],
    });
    const { result: patRes } = await askPlan(patBase, (ids) => but(ids, ['Booking', 'Wiki'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const patClinics = patRes.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const [patMac] = patBase.machines;
    const withFamily = {
      ...patBase,
      machines: [{
        ...patMac,
        threads: [
          ...patMac.threads,
          thread('a', 'Why is the family tax so late?', { id: 'family-loose', made: 1 }),
          thread('e', 'Why is it so slow?', { id: 'work-loose', made: 1 }),
        ],
      }],
    };
    const afterFamily = await askPlan(withFamily, () => null, { last: patRes.last, hidden: new Set([patClinics]) });
    expect(afterFamily.sorted.groups.find(({ key }) => key === 'home')!.threads).toEqual(['Studio:family-loose']);
    expect(afterFamily.sorted.groups.find(({ key }) => key === patClinics)!.threads).toEqual(['Studio:work-loose']);
  });

  it('never hides a row joined to a hidden client when another client is known in it too', async () => {
    const base = facts({
      machines: [machine('Studio', [
        project('a', 'app', 'fl-care/app'), project('x', 'lamps', 'danareyes/lamps'),
      ], [
        thread('a', 'App', { made: 20, pulls: [['fl-care/app', 1, 'FL-1 one'], ['fl-care/app', 2, 'FL-2 two'], ['fl-care/app', 3, 'FL-3 three']] }),
        thread('x', 'Lamps', { made: 20, pinned: true }),
      ])],
      board: [
        row('linear:linearProjects', 'App', null, [['FL-1', 'One'], ['FL-2', 'Two'], ['FL-3', 'Three']]),
        row('linear:linearProjects', 'Alpha', 'Migration', [['FL-4', 'Four']]),
        row('linear:linearProjects', 'Beta', 'Migration', [['FL-5', 'Five']]),
        row('linear:linearProjects', 'Gamma', 'Migration', [['FL-6', 'Six']]),
      ],
    });
    const { result } = await askPlan(base, (ids) => but(ids, ['App', 'Alpha', 'Beta', 'Gamma'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })), [{ id: 'N1', name: 'Clinics' }]));
    const clinicsKey = result.last!.groups.find(({ name }) => name === 'Clinics')!.key;
    const [studioMac] = base.machines;
    // A new visible client repo contoso/shop (not in last.workstreams) shares a new project "Handover" with hidden fl-care.
    const mixed = {
      ...base,
      machines: [{
        ...studioMac,
        projects: [...studioMac.projects, project('s', 'shop', 'contoso/shop')],
        threads: [
          ...studioMac.threads,
          thread('s', 'Check handover', { made: 2, issues: ['HO-1'] }),
          thread('a', 'Finish handover', { made: 2, issues: ['HO-2'] }),
        ],
      }],
      board: [...base.board, row('linear:linearProjects', 'Handover', 'Migration', [['HO-1', 'Export'], ['HO-2', 'Import']])],
    };
    const afterHidden = await askPlan(mixed, () => null, { last: result.last, hidden: new Set([clinicsKey]), ask: silent });
    expect(afterHidden.list.Migration).toEqual(['Handover']);
    expect(afterHidden.list.Clinics).not.toContain('Handover');
  });

  it('falls back to all rows in a visible group when a client\'s own old rows are tied', async () => {
    const base = facts({
      machines: [machine('Studio', [
        project('c1', 'carts', 'contoso/carts'), project('c2', 'catalog', 'contoso/catalog'), project('fold', 'Contoso'), project('x', 'lamps', 'danareyes/lamps'),
      ], [
        thread('c1', 'Carts', { made: 20 }),
        thread('c2', 'Catalog', { made: 20 }),
        thread('fold', 'Guides', { made: 20 }),
        thread('fold', 'Pricing', { made: 20 }),
        thread('fold', 'Support', { made: 20 }),
        thread('x', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result } = await askPlan(base, (ids) => but(ids, [
      ...['Carts', 'Guides', 'Pricing', 'Support'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })),
      ...['Catalog', 'Lamps'].map((name) => ({ name, group: 'N2', has: [ids.row(name)] })),
    ], [{ id: 'N1', name: 'Old shop' }, { id: 'N2', name: 'New shop' }]));
    const [studioMac] = base.machines;
    const grown = {
      ...base,
      machines: [{
        ...studioMac,
        projects: [...studioMac.projects, project('c3', 'returns', 'contoso/returns')],
        threads: [...studioMac.threads, thread('c3', 'Returns', { made: 2 })],
      }],
    };
    const visible = await askPlan(grown, () => null, { last: result.last, ask: silent });
    const owners = new Owners(grown, visible.work);
    const guides = visible.rules.workstreams.find(({ name }) => name === 'Guides')!;
    const returns = visible.rules.workstreams.find(({ name }) => name === 'Returns')!;
    expect(owners.ownerOf(guides)).toBeNull();
    expect(owners.areOne(returns, guides)).toBe(false);
    expect(visible.list['Old shop']).toEqual(['Carts', 'Guides', 'Pricing', 'Returns', 'Support']);
    expect(visible.list.Contoso).toBeUndefined();
  });

  it('does not hide new work of a client that still has a visible group from the same rules group', async () => {
    const names = ['carts', 'orders', 'invoices', 'catalog', 'search'] as const;
    const base = facts({
      machines: [machine('Studio', [
        ...names.map((name) => project(name, name, `contoso/${name}`)), project('f', 'app', 'fl-care/app'),
      ], [
        ...names.map((name) => thread(name, name, { made: 20 })),
        thread('f', 'Lamps', { made: 20, pinned: true }),
      ])],
    });
    const { result } = await askPlan(base, (ids) => but(ids, [
      ...['Carts', 'Orders', 'Invoices'].map((name) => ({ name, group: 'N1', has: [ids.row(name)] })),
      ...['Catalog', 'Search'].map((name) => ({ name, group: 'N2', has: [ids.row(name)] })),
    ], [{ id: 'N1', name: 'Old shop' }, { id: 'N2', name: 'New shop' }]));
    const [studioMac] = base.machines;
    const grown = {
      ...base,
      machines: [{
        ...studioMac,
        projects: [...studioMac.projects, project('ret', 'returns', 'contoso/returns')],
        threads: [...studioMac.threads, thread('ret', 'Returns', { made: 2 })],
      }],
    };
    const oldShopKey = result.last!.groups.find(({ name }) => name === 'Old shop')!.key;
    // Hiding only Old shop keeps new Contoso work visible instead of swallowing it into Old shop.
    const partial = await askPlan(grown, () => null, { last: result.last, hidden: new Set([oldShopKey]), ask: silent });
    expect(partial.list['Old shop']).toEqual(['Carts', 'Invoices', 'Orders']);
    expect(partial.list['New shop']).toEqual(['Catalog', 'Search']);
    expect(partial.list.Contoso).toEqual(['Returns']);
    // With nothing hidden, Returns follows the majority into Old shop and no visible row vanishes.
    const allVisible = await askPlan(grown, () => null, { last: result.last, ask: silent });
    expect(allVisible.list['Old shop']).toEqual(['Carts', 'Invoices', 'Orders', 'Returns']);
    expect(allVisible.list['New shop']).toEqual(['Catalog', 'Search']);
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
