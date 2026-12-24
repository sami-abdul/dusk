import { describe, expect, it } from 'vitest';
import { dataOf } from '../../__tests__/made-up-plan.js';
import { facts, machine, project, pull, reviews, row, thread } from '../../__tests__/made-up-work.js';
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
        reviews([pull('danareyes/patient-app', 7, 'Correct the footer', true)]),
      ],
    }));
    expect(sent).toEqual({
      groups: [{ id: 'G1', name: 'Personal', fixed: true }, { id: 'G2', name: 'Northwind' }],
      list: [
        {
          id: 'W1', name: 'Patient app', group: 'G2', threads: { T1: 'Northwind: Patient app' }, repositories: { P1: 'patient-app' }, projects: { P2: 'Patient app' },
          open: { tasks: 1, pulls: 1, agents: 1 }, tasks: ['Import records'], pulls: ['Correct the footer'],
        },
        { id: 'W2', name: 'Lisbon trip', group: 'G1', threads: { T2: 'Lisbon trip' }, open: { tasks: 0, pulls: 0, agents: 0 } },
      ],
    });
    expect(text).not.toMatch(/danareyes|dana reyes|studio mac|thread-|github|https?:|linear|NW-/i);
  });

  it.each([
    ['Ask dana@northwind.example about https://northwind.example/x?key=abc today', 'Ask about today'], ['Is www.northwind.example/login slow', 'Is slow'],
    ['Ping @danareyes about the shop', 'Ping about the shop'], ['Release danareyes/shop today', 'Release shop today'], ['[NW-31] Retry failed invoices', 'Retry failed invoices'],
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
});

describe('what stands for a row', () => {
  const life = (more: Partial<WorkFacts> = {}) => facts({
    machines: [machine('Studio', ['Orders', 'Harbour', 'Ledger', 'Atlas', 'Radio'].map((name) => project(name, name.toLowerCase(), `northwind/${name.toLowerCase()}`)), [
      thread('Orders', 'Orders', { made: 30 }), thread('Orders', 'Check the totals', { by: 'agent' }),
      thread('Harbour', 'Tide table', { by: 'agent', moved: 1 }), thread('Harbour', '/code-review', { by: 'agent' }), thread('Harbour', 'Review PR 88, round 3', { by: 'agent' }),
      ...['Berths', 'Fees', 'Crane'].map((title, i) => thread('Harbour', title, { by: 'agent', made: 50, moved: 20 + i })),
      thread('Ledger', 'Adversarial review of the import', { by: 'agent' }), thread('Atlas', '/loop 5m', { by: 'agent' }),
      thread('Radio', 'Add a station', { by: 'agent', pulls: [['northwind/radio', 4, '']] }),
    ])],
    board: [reviews([...[1, 2, 3, 4].map((number) => pull('northwind/orders', number, `Change ${'abcd'[number - 1]}`)), pull('northwind/ledger', 9, '')])],
    ...more,
  });

  it('is what the person calls it, then a few of its newest titles, and what agents do only where nothing else speaks', () => {
    const { row } = ask(life());
    expect(row('Orders')).toMatchObject({ threads: { T1: 'Orders' }, pulls: ['Change d', 'Change c'], open: { pulls: 4, agents: 1 } });
    expect(row('Orders')).not.toHaveProperty('agents');
    expect(row('Harbour')).toMatchObject({ agents: ['Tide table', 'Berths', 'Fees'], open: { agents: 3 } });
  });

  it('is a review when agents did nothing else, never a command, and an agent\'s title for a pull request without one', () => {
    const { row } = ask(life());
    expect(row('Ledger')).toMatchObject({ agents: ['Adversarial review of the import'], open: { pulls: 1 } });
    expect(row('Atlas')).toEqual({ id: expect.any(String), name: 'Atlas', group: 'G2', repositories: { [Object.keys(row('Atlas')!.repositories!)[0]]: 'atlas' }, open: { tasks: 0, pulls: 0, agents: 1 } });
    expect(row('Radio')).toMatchObject({ agents: ['Add a station'], open: { pulls: 1 } });
  });
});

describe('how long a question gets', () => {
  const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
  const many = facts({
    machines: [machine('Studio', letters.map((letter) => project(letter, `${letter}${letter}-garden`, `northwind/${letter}${letter}-garden`)), [
      ...letters.flatMap((letter, i) => [
        ...(i % 2 ? [thread(letter, `${letter.toUpperCase()}${letter} garden`, { made: 30, moved: i })] : []), ...[1, 2, 3].map((n) => thread(letter, `Plant ${letter} number ${n}`, { by: 'agent' })),
      ]),
      ...letters.map((letter, i) => thread('a', `How do I water ${letter}${letter}?`, { made: i + 1, moved: i })),
    ])],
  });

  it('is never more than its ceiling, and what matters least stays out first', () => {
    const { text, sent, rows, things, sorted } = ask(many, {}, 6_000);
    expect(text.length).toBeLessThanOrEqual(6_000);
    expect(sent.list.length).toBeLessThan(sorted.workstreams.length);
    expect(sent.list.filter(({ threads }) => threads)).toHaveLength(13);
    expect(sent.list.map(({ id }) => id)).toEqual([...rows.keys()]);
    expect([...things.values()].every((thing) => !thing.row || rows.has(thing.row.id))).toBe(true);
  });

  it('has the newest of the threads that are in no row', () => {
    const { sent } = ask(many, {}, 6_000);
    const loose = sent.groups.flatMap((group) => Object.values(group.loose ?? {}));
    expect(loose.length).toBeGreaterThan(5);
    expect(loose).toEqual(letters.map((letter) => `How do I water ${letter}${letter}?`).slice(0, loose.length));
  });

  it('fits the largest life there is', () => {
    const words = 'river copper maple signal harbor lantern orchid quartz meadow falcon ginger velvet cedar pepper marble cobalt willow saffron thunder walnut'.split(' ');
    const name = (i: number) => `${words[i % 20]}-${words[(i * 7 + 3) % 20]}`;
    const all = <T>(length: number, make: (i: number) => T) => Array.from({ length }, (_, i) => make(i));
    const { text, rows, sorted } = ask(facts({
      machines: [machine('Studio', all(60, (i) => project(`p${i}`, name(i), `northwind/${name(i)}`)), all(5_600, (i) => thread(`p${i % 60}`, i % 100 ? `Fix the ${name(i)} step ${i}` : `Northwind: ${name(i / 100)}`, { id: `t${i}`, by: i % 100 ? 'agent' : 'user', moved: i % 40, made: 41 })))],
      board: [...all(40, (p) => row('linear:linearProjects', name(p + 60), 'Northwind', all(28, (i) => [`NW-${p * 28 + i}`, `Something about ${name(i)}`]))), reviews(all(380, (i) => pull(`northwind/${name(i % 60)}`, i + 1, `Change ${name(i)}`)))],
    }));
    expect(rows.size).toBe(sorted.workstreams.length);
    expect(text.length).toBeLessThan(QUESTION_CHARS * 0.75);
  });
});
