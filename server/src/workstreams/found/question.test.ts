import { describe, expect, it } from 'vitest';
import { dataOf } from '../../__tests__/made-up-plan.js';
import { facts, machine, project, pull, reviews, row, thread, workspace } from '../../__tests__/made-up-work.js';
import { MARKS_AS_NUMBERS } from '../../services/automation-llm.js';
import { gather, type WorkFacts } from './facts.js';
import { asking, QUESTION_CHARS, type Asked } from './question.js';
import { sortByRules } from './rules.js';
import { atOnce } from './slices.js';

/** What goes out about these lists. */
function ask(given: WorkFacts, more: Partial<Asked> = {}, limit?: number) {
  const work = gather(given);
  const sorted = sortByRules(given, work);
  const asked = atOnce(asking(given, work, { sorted, settled: () => undefined, hidden: new Set(), ...more }, limit));
  return { ...asked, sorted, sent: dataOf(asked.text), row: (name: string) => dataOf(asked.text).list.find((one) => one.name === name) };
}

describe('what a plan is asked', () => {
  it('has names, numbers and IDs of its own, and nothing else', () => {
    const { sent, text } = ask(facts({
      machines: [machine('Studio Mac', [project('p1', 'patient-app', 'danareyes/patient-app'), project('p2', 'Personal')], [
        thread('p1', 'Northwind: Patient app', { id: 'thread-one', made: 40 }), thread('p1', 'Northwind: Patient app sign-in', { id: 'thread-two', made: 9, settled: true }),
        thread('p1', 'Booking test', { by: 'agent', from: 'Studio Mac:thread-one', moved: 3 }), thread('p1', 'Old test', { by: 'agent', from: 'Studio Mac:thread-one', made: 60, moved: 40 }),
        thread('p2', 'Lisbon trip', { id: 'thread-three', made: 6 }),
      ])],
      board: [
        row('linear:linearProjects', 'Patient app', 'Northwind', [['NW-31', 'NW-31 Import records', { by: 'Dana Reyes' }], ['NW-32', 'Close the beta', { state: 'completed' }]]),
        row('linear:linearProjects', 'Billing', 'Northwind', [['NW-40', 'Retry failed invoices']]),
        reviews([pull('danareyes/patient-app', 7, 'Correct the footer', true)]),
      ],
    }));
    expect(sent).toEqual({
      groups: [{ id: 'G1', name: 'Work', fixed: true }, { id: 'G2', name: 'Personal', fixed: true }],
      list: [
        {
          id: 'W1', name: 'Northwind patient app', group: 'G1', threads: { T1: 'Northwind: Patient app' }, projects: { P1: 'Patient app (Linear, in Northwind)' }, repositories: { P2: 'patient-app' },
          open: { tasks: 1, pulls: 1, agents: 1 }, tasks: ['Import records'], pulls: ['Correct the footer'],
        },
        { id: 'W2', name: 'Lisbon trip', group: 'G2', threads: { T2: 'Lisbon trip' }, folders: { P3: 'Personal' }, open: { tasks: 0, pulls: 0, agents: 0 } },
        { id: 'W3', name: 'Billing', group: 'G1', projects: { P4: 'Billing (Linear, in Northwind)' }, open: { tasks: 1, pulls: 0, agents: 0 }, tasks: ['Retry failed invoices'] },
      ],
    });
    expect(text).not.toMatch(/danareyes|dana reyes|studio mac|thread-|github|https?:|linear(?!, )|NW-/i);
  });

  it('tells how to read the marks that go out as numbers, and has none of them in its own words', () => {
    const { text } = ask(facts({ machines: [machine('Studio', [project('p', 'shop')], [thread('p', 'Save $500 on hosting', { made: 20, pinned: true })])] }));
    const words = text.slice(0, text.lastIndexOf('\n'));
    expect(words).toContain(MARKS_AS_NUMBERS);
    expect(words).not.toMatch(/[@$]/);
    expect(text.slice(words.length)).toContain('$500');
  });

  it.each([
    ['Ask dana@northwind.example about https://northwind.example/x?key=abc today', 'Ask about today'], ['Is www.northwind.example/login slow', 'Is slow'],
    ['Ping @danareyes about the shop', 'Ping about the shop'], ['Release danareyes/shop today', 'Release shop today'], ['[NW-31] Retry failed invoices', 'Retry failed invoices'],
    ['Look into danareyes/shop.', 'Look into shop.'], ['Clone danareyes/shop.git again', 'Clone shop.git again'], ['Is danareyes/old-shop still there', 'Is old-shop still there'], ['Move DanaReyes/garden here', 'Move garden here'],
    ['Contoso/Shop with new labels', 'Contoso/Shop with new labels'],
    ['Look at ~/code/shop/src for typos', 'Look at for typos'], ['Read /srv/shop/.env first', 'Read first'], ['Clean C:\\Shop\\Old folders', 'Clean folders'], ['Why src/pages/App.tsx crashes', 'Why crashes'],
    ['Call +49 170 1234567 back', 'Call back'], ['Rotate abcdefghijklmnopqrstuvwxyz0123456789 now', 'Rotate now'], ['Turn\u202e this\u200b around\n', 'Turn this around'],
    ['COVID-19 dashboard', 'COVID-19 dashboard'], ['CI/CD and A/B tests', 'CI/CD and A/B tests'], ['Rechnungen für März prüfen 🧾', 'Rechnungen für März prüfen 🧾'],
    ['One word after the other '.repeat(9), `${'One word after the other '.repeat(9).slice(0, 90).trim()}…`], ['#214', undefined], ['https://northwind.example', undefined],
  ])('sends the title "%s" as "%s"', (title, sent) => {
    const { things, sent: { groups, list } } = ask(facts({
      machines: [machine('Studio', [project('p', 'shop', 'danareyes/shop')], [thread('p', title, { made: 20, pinned: true })])],
      board: [row('linear:linearProjects', 'Platform', 'Northwind', [['NW-31', 'Invoices']])],
    }));
    const threads = Object.assign({}, ...groups.map(({ loose }) => loose), ...list.map((one) => one.threads)) as Record<string, string>;
    expect(Object.values(threads)).toEqual(sent === undefined ? [] : [sent]);
    // Nobody can speak of what did not go out.
    expect([...things.values()].filter(({ kind }) => kind === 'thread').map(({ id }) => id)).toEqual(Object.keys(threads));
  });

  it.each([['Release northwind/web/shop today', 'Release shop today'], ['Move northwind/web/old-shop here', 'Move old-shop here']])('leaves an owner out of "%s" that is a group in a group', (title, sent) => {
    const { sent: { groups, list } } = ask(facts({ machines: [machine('Studio', [project('p', 'shop', 'northwind/web/shop')], [thread('p', title, { made: 20, pinned: true })])] }));
    expect(Object.values(Object.assign({}, ...groups.map(({ loose }) => loose), ...list.map((one) => one.threads)))).toEqual([sent]);
  });
});

describe('a group that the person hid', () => {
  // An agent of "Reports" did something in the repository of the other client.
  const given = facts({
    machines: [machine('Studio', [project('p', 'platform', 'northwind/platform'), project('s', 'shop-web', 'contoso/shop-web')], [
      thread('p', 'Northwind: Reports', { id: 'reports', made: 20 }), thread('p', 'Northwind: Billing', { made: 20 }), thread('s', 'Contoso: Shop', { made: 20 }), thread('s', 'Contoso: Newsletter', { made: 20 }),
      thread('s', 'Read the orders', { by: 'agent', from: 'Studio:reports', pulls: [['contoso/shop-web', 8, 'Read the orders of the shop']] }),
    ])],
  });

  it('goes out in no row of another group whose agents were there too', () => {
    expect(ask(given).row('Reports')).toMatchObject({ workedIn: ['northwind/platform', 'contoso/shop-web'], pulls: ['Read the orders of the shop'] });
    const { text, sent, row } = ask(given, { hidden: new Set(['found:contoso']) });
    expect(row('Reports')).toMatchObject({ threads: { T1: 'Northwind: Reports' }, workedIn: ['northwind/platform'], open: { pulls: 1, agents: 1 } });
    expect(sent.list.map(({ name }) => name)).toEqual(['Reports', 'Billing']);
    expect(text.slice(text.lastIndexOf('\n'))).not.toMatch(/shop|contoso|newsletter/i);
  });

  it('goes out in no row whose agents are the only ones in its repository', () => {
    const { machines: [one] } = given;
    const alone = { ...given, machines: [{ ...one, projects: [...one.projects, project('b', 'blog', 'contoso/blog')], threads: [...one.threads.filter(({ title }) => !title.startsWith('Contoso')), thread('b', 'Contoso: Blog', { made: 20 }), thread('b', 'Contoso: Podcast', { made: 20 })] }] };
    const filed = { ...alone, ownWorkspaces: true, workspaces: ['Northwind', 'Contoso'].map((name) => workspace(name.toLowerCase(), name, { githubOrgs: [name.toLowerCase()] })) };
    for (const [its, key] of [[alone, 'found:contoso'], [filed, 'contoso']] as const) {
      const [all, less] = [ask(its), ask(its, { hidden: new Set([key]) })].map(({ text }) => text.slice(text.lastIndexOf('\n')));
      expect(all).toMatch(/shop-web.*Read the orders of the shop/);
      expect(less).toContain('Northwind: Reports');
      expect(less).not.toMatch(/shop|blog|podcast|contoso/i);
    }
    // A plan can call the group something else than the owner of its repositories.
    const { sorted } = ask(alone);
    const renamed = { ...sorted, groups: sorted.groups.map((group) => (group.key === 'found:contoso' ? { ...group, name: 'Retail' } : group)) };
    const { text } = ask(alone, { sorted: renamed, hidden: new Set(['found:contoso']) });
    expect(text.slice(text.lastIndexOf('\n'))).not.toMatch(/shop|blog|podcast|contoso|retail/i);
  });
});

describe('what stands for a row', () => {
  /** A pull request that T3 knows of a thread, and has not looked at yet. */
  const nameless = (name: string, number: number) => ({ pulls: [[`northwind/${name}`, number, '']] as [string, number, string][] });
  const { row, rows } = ask(facts({
    machines: [machine('Studio', ['Orders', 'Harbour', 'Ledger', 'Atlas'].map((name) => project(name, name.toLowerCase(), `northwind/${name.toLowerCase()}`)), [
      thread('Orders', 'Orders', { made: 30 }), thread('Orders', 'Check the totals', { by: 'agent' }),
      thread('Harbour', 'Tide table', { by: 'agent', moved: 1, ...nameless('harbour', 5) }), thread('Harbour', '/code-review', { by: 'agent' }), thread('Harbour', 'Review PR 88, round 3', { by: 'agent' }),
      ...['Berths', 'Fees', 'Crane'].map((title, i) => thread('Harbour', title, { by: 'agent', made: 50, moved: 20 + i })),
      thread('Ledger', 'Adversarial review of the import', { by: 'agent', ...nameless('ledger', 6) }), thread('Atlas', '/loop 5m', { by: 'agent', ...nameless('atlas', 7) }),
    ])],
    board: [reviews([1, 2, 3, 4].map((number) => pull('northwind/orders', number, `Change ${'abcd'[number - 1]}`)))],
  }));

  it('is what the person calls it, then a few of its newest titles', () => {
    expect(row('Orders')).toMatchObject({ threads: { T1: 'Orders' }, pulls: ['Change d', 'Change c'], open: { pulls: 4, agents: 1 } });
    expect(row('Orders')).not.toHaveProperty('agents');
  });

  it('is what agents do only where nothing else speaks: their work first, a review when there is no more, and never a command', () => {
    expect(rows.size).toBe(4);
    expect(row('Harbour')).toMatchObject({ agents: ['Tide table', 'Berths', 'Fees'], open: { pulls: 1, agents: 3 } });
    expect(row('Ledger')).toMatchObject({ agents: ['Adversarial review of the import'], open: { pulls: 1, agents: 1 } });
    expect(row('Atlas')).toMatchObject({ repositories: { P4: 'northwind/atlas' }, open: { pulls: 1, agents: 1 } });
    expect(row('Atlas')).not.toHaveProperty('agents');
  });
});

describe('how long a question gets', () => {
  const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
  const question = (letter: string) => `How do I water ${letter}${letter} when it does not rain for a whole month?`;
  // Thirteen repositories with a thread of the person's, as many where only agents work, and questions that are no work.
  const garden = facts({
    machines: [machine('Studio', [...letters.map((letter) => project(letter, `${letter}${letter}-garden`, `northwind/${letter}${letter}-garden`)), project('home', 'Personal')], [
      ...letters.map((letter, i) => i % 2
        ? thread(letter, `${letter.toUpperCase()}${letter} garden`, { made: 30, moved: i })
        : thread(letter, `Plant ${letter}`, { by: 'agent', pulls: [[`northwind/${letter}${letter}-garden`, i + 1, `Plant ${letter}`]] })),
      ...letters.map((letter, i) => thread('home', question(letter), { made: i + 1, moved: i })),
    ])],
  });
  const all = ask(garden);

  it('is never more than its ceiling, and what matters least stays out first', () => {
    expect([all.text.length <= QUESTION_CHARS, all.sent.list.length]).toEqual([true, 26]);
    const { text, sent, rows, things } = ask(garden, {}, all.text.length - 1_000);
    expect(text.length).toBeLessThanOrEqual(all.text.length - 1_000);
    expect(sent.list.length).toBeLessThan(26);
    expect(sent.list.filter(({ threads }) => threads)).toHaveLength(13);
    // An answer can speak of what went out, and of nothing else.
    expect([...rows.keys()]).toEqual(sent.list.map(({ id }) => id));
    expect([...things.values()].every((thing) => !thing.row || rows.has(thing.row.id))).toBe(true);
  });

  it('leaves out every row that matters less than one without room, also a short one', () => {
    const { sent } = ask(garden, {}, all.text.length - 3_000);
    expect(sent.list.length).toBeGreaterThan(0);
    expect(sent.list.every(({ threads }) => threads)).toBe(true);
  });

  it('has the newest of the threads that are in no row', () => {
    const loose = ask(garden, {}, 5_000).sent.groups.flatMap((group) => Object.values(group.loose ?? {}));
    expect(loose.length).toBeGreaterThan(5);
    expect(loose.length).toBeLessThan(26);
    expect(loose).toEqual(letters.map(question).slice(0, loose.length));
  });
});
