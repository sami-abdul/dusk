import { describe, expect, it } from 'vitest';
import { askPlan, busy, but, BY_RULES, dataOf, FILED, studio, type Ids } from '../../__tests__/made-up-plan.js';
import { facts, machine, project, thread, workspace } from '../../__tests__/made-up-work.js';
import type { LastList } from './last.js';
import { isNamedIn } from './mentions.js';
import type { Theirs } from './plan.js';
import { QUESTION_CHARS, type Settled } from './question.js';
import type { DismissedRow } from './said.js';

/** What the person wrote, about rows by their name and about groups by their key. */
const wrote = (rows: Record<string, string>, groups: Record<string, string> = {}): Pick<Theirs, 'context' | 'groupContext'> =>
  ({ context: ({ name }) => rows[name] ?? null, groupContext: (key) => groups[key] ?? null });
/** The rows by their name, and the groups by their key, where no plan has read that yet. */
const news = (...names: string[]): Pick<Theirs, 'isNews'> => ({ isNews: (of) => names.includes(typeof of === 'string' ? of : of.name) });
/** An answer that puts one row, or several, into a group. */
const into = (group: string, name: string, ...rows: string[]) => (ids: Ids) => but(ids, [{ name, group: ids.group(group), has: ids.rows(...(rows.length ? rows : [name])) }]);
/** As the server stores it. */
const stored = (last: LastList | null): LastList => JSON.parse(JSON.stringify(last));
const NO_ROOM = { ask: async () => ({ ok: false, reason: 'no_room', note: 'Out of room.' } as const) };

describe('what the person wrote about a row or a group', () => {
  it('goes out with it, with its lines, and without what never goes out', async () => {
    const { question } = await askPlan(busy(), (ids) => ids.same(), wrote(
      { 'Patient app': 'The app for clinics.\n\n- The code is in https://github.com/northwind/px-mobile/pulls and northwind/patient-app\n- Dana decides: dana@northwind.example, +49 170 1234567\n- https://northwind.example/login?key=abc' },
      { 'found:contoso': 'Everything that sells shoes' },
    ));
    const { groups, list } = dataOf(question);
    expect(list.find(({ name }) => name === 'Patient app')!.context).toBe('The app for clinics.\n- The code is in px-mobile and patient-app\n- Dana decides: ,');
    expect(groups.map(({ name, context }) => [name, context])).toContainEqual(['Contoso', 'Everything that sells shoes']);
    expect(question).not.toMatch(/github|northwind\.example|1234567/);
    // Nothing explains what is not there.
    const { question: plain } = await askPlan(busy(), (ids) => ids.same());
    expect([question, plain].map((text) => text.includes('"context" is'))).toEqual([true, false]);
  });

  it('says nothing of a group that they hid', async () => {
    const { question } = await askPlan(busy(), (ids) => ids.same(), { ...wrote({ Shop: 'Sells red boots' }, { 'found:contoso': 'The boot maker' }), hidden: new Set(['found:contoso']) });
    expect(question).not.toMatch(/boot/);
  });

  it('puts two rows together although the title of one names another client, and they stay together', async () => {
    const say = into('Northwind', 'Patient app', 'Patient app', 'Shop');
    expect((await askPlan(busy(), say)).list).toEqual(BY_RULES);
    const { list, inside, result } = await askPlan(busy(), say, wrote({ 'Patient app': 'The app and its shop, which Contoso pays for.' }));
    expect(list).toEqual({ ...BY_RULES, Contoso: ['Newsletter'] });
    expect(inside('Patient app')).toMatchObject({ threads: ['Contoso / Shop', 'Northwind: Patient app'], pulls: [7] });
    // The words can stand at either of the two.
    expect((await askPlan(busy(), say, wrote({ Shop: 'This is part of the patient app.' }))).list).toEqual(list);
    // Neither a look without a plan nor another answer goes by that title again.
    const later = await askPlan(busy(), () => null, { last: stored(result.last), ...NO_ROOM });
    expect(later.list).toEqual(list);
    expect((await askPlan(busy(), (ids) => ids.same(), { last: stored(result.last) })).list).toEqual(list);
    // Words that name only Shop do not open the row for another unmentioned workstream of that client.
    const greedy = into('Northwind', 'Patient app', 'Patient app', 'Shop', 'Newsletter');
    const bounded = await askPlan(busy(), greedy, wrote({ 'Patient app': 'Includes the shop.' }));
    expect(bounded.list.Contoso).toEqual(['Newsletter']);
    expect(bounded.inside('Patient app').threads).toEqual(['Contoso / Shop', 'Northwind: Patient app']);
  });

  it('moves a repository to the row that it belongs to', async () => {
    const { inside } = await askPlan(busy(), (ids) => but(ids, [{ name: 'Billing', group: ids.group('Northwind'), has: [ids.row('Billing'), ids.place('px-mobile')] }]), wrote({ Billing: 'The code for phones belongs here.' }));
    expect(inside('Billing')).toMatchObject({ places: ['Platform', 'northwind/platform', 'northwind/px-mobile'], pulls: [3] });
  });

  it('decides the group before a title does, but not before the settings file or the border of a group kept apart', async () => {
    const say = into('Contoso', 'Billing');
    expect((await askPlan(busy(), say)).list).toEqual(BY_RULES);
    const { list, result } = await askPlan(busy(), say, wrote({ Billing: 'We do this for Contoso now, no longer for Northwind.' }));
    expect(list.Contoso).toEqual(['Billing', 'Newsletter', 'Shop']);
    expect((await askPlan(busy(), () => null, { last: stored(result.last), ...NO_ROOM })).list).toEqual(list);
    expect((await askPlan(busy(), say, wrote({}, { 'found:contoso': 'The shop, its newsletter and the billing for both' }))).list).toEqual(list);
    // Words that do not say so leave the title right.
    for (const text of ['Invoices and reminders', 'This is not for Contoso.', 'Not part of it:\n- Contoso']) expect((await askPlan(busy(), say, wrote({ Billing: text }))).list).toEqual(BY_RULES);
    expect((await askPlan(studio(), into('Studio: Products', 'Harbour site'), wrote({ 'Harbour site': 'One of the products' }))).list).toEqual(FILED);
    expect((await askPlan(studio(), into('Studio: Products', 'Billing'), wrote({ Billing: 'One of the products' }))).list).toEqual(FILED);
  });

  it('decides it also before a title that names a group of the settings file, at every later look too', async () => {
    const life = () => busy({ ownWorkspaces: true, workspaces: [workspace('shoes', 'Contoso'), workspace('clinics', 'Northwind', { fallback: true })] });
    const say = into('Northwind', 'Newsletter');
    const { list: before } = await askPlan(life(), say);
    expect(before).toEqual(BY_RULES);
    const { list, result } = await askPlan(life(), say, wrote({ Newsletter: 'It goes to the clinics of Northwind.' }));
    expect(list).toEqual({ ...BY_RULES, Contoso: ['Shop'], Northwind: ['Billing', 'Exports', 'Newsletter', 'Patient app', 'Px mobile', 'Reports'] });
    let { last } = result;
    for (const more of [NO_ROOM, {}, NO_ROOM]) {
      const next = await askPlan(life(), (ids) => ids.same(), { last: stored(last), ...more });
      expect(next.list).toEqual(list);
      ({ last } = next.result);
    }
  });

  it('keeps two rows apart that they wrote about or changed', async () => {
    const say = into('Northwind', 'Money', 'Billing', 'Reports');
    expect((await askPlan(busy(), say, wrote({ Billing: 'Invoices', Reports: 'Part of the billing' }))).list).toEqual(BY_RULES);
    const named = { settled: ({ name }: { name: string }): Settled | undefined => (name === 'Billing' ? { name: true } : undefined) };
    expect((await askPlan(busy(), say, { ...named, ...wrote({ Reports: 'Part of the billing' }) })).list).toEqual(BY_RULES);
    expect((await askPlan(busy(), say, wrote({ Reports: 'Part of the billing' }))).list.Northwind).toEqual(['Exports', 'Money', 'Patient app', 'Px mobile']);
  });

  it('opens what stood where no plan has read it yet, and nothing else', async () => {
    const { result: { last } } = await askPlan(busy(), (ids) => ids.same());
    const say = (ids: Ids) => but(ids, [{ name: 'Invoices', group: ids.group('Personal'), has: [ids.row('Billing')] }, { name: 'Journey', group: ids.group('Contoso'), has: [ids.row('Lisbon trip')] }]);
    const words = wrote({ Billing: 'My own invoices, a personal thing' });
    const second = await askPlan(busy(), say, { last, ...words, ...news('Billing') });
    expect(second.list).toEqual({ ...BY_RULES, Personal: ['Invoices', 'Lisbon trip', 'Taxes 2026'], Northwind: ['Exports', 'Patient app', 'Px mobile', 'Reports'] });
    expect(dataOf(second.question).list.filter((row) => !row.last).map(({ name }) => name)).toEqual(['Billing']);
    // At the next look the text is known, and what it did stays.
    const third = await askPlan(busy(), (ids) => but(ids, [{ name: 'Bills', group: ids.group('Contoso'), has: [ids.row('Invoices')] }]), { last: stored(second.result.last), ...words });
    expect(third.list).toEqual(second.list);
  });

  it('opens the group that a new text is about, for what goes there and what leaves it', async () => {
    const { result: { last } } = await askPlan(studio(), (ids) => ids.same());
    const say = into('Studio: Clients', 'Village dentist');
    expect((await askPlan(studio(), say, { last })).list).toEqual(FILED);
    for (const group of ['clients', 'products']) {
      const words = wrote({}, { [group]: 'Who pays us goes to the clients' });
      const { list, result } = await askPlan(studio(), say, { last, ...words, ...news(group) });
      expect(list['Studio: Clients']).toEqual(['Harbour site', 'Village dentist']);
      expect((await askPlan(studio(), into('Studio: Products', 'Village dentist'), { last: stored(result.last), ...words })).list).toEqual(list);
    }
  });

  it('has a share of the question, and each of too many long texts is cut', async () => {
    const names = 'abcdefghijklmnopqrstuvwxyz'.split('').map((letter) => `${letter.toUpperCase()}${letter} garden`);
    const slug = (name: string) => name.replace(' ', '-').toLowerCase();
    const gardens = facts({ machines: [machine('Studio', names.map((name) => project(name, slug(name), `northwind/${slug(name)}`)), names.map((name) => thread(name, name, { made: 30 })))] });
    const { question } = await askPlan(gardens, (ids) => ids.same(), { context: ({ name }) => (name === 'Aa garden' ? 'Roses only' : `${name}. ${'One word after the other '.repeat(79)}`) });
    const texts = dataOf(question).list.map(({ context }) => context!);
    expect(question.length).toBeLessThanOrEqual(QUESTION_CHARS);
    expect(texts).toHaveLength(26);
    expect(texts[0]).toBe('Roses only');
    expect(texts.slice(1).every((text) => text.length > 400 && text.endsWith('…'))).toBe(true);
    expect(texts.join('').length).toBeLessThanOrEqual(QUESTION_CHARS * 0.3 + texts.length);
  });
});

it.each([
  ['We do this for Contoso now.', 'Contoso', true], ['contoso pays, not Northwind', 'Contoso', true], ['Contoso pays, not Northwind', 'Northwind', false], ["It isn't for Contoso", 'Contoso', false],
  ['No longer for Northwind but for Contoso', 'Contoso', true], ['Contoso does not pay for it', 'Contoso', false], ['Without:\n- the shop\n- Contoso', 'Contoso', false], ['Belongs to:\n- Contoso', 'Contoso', true],
  ['The exports go here', 'Export', true], ['It is about it', 'IT', false], ['Contosoft', 'Contoso', false],
])('reads in "%s" whether it says %s', (text, name, isSaid) => {
  expect(isNamedIn(text, name)).toBe(isSaid);
});

describe('what the person took out of the list', () => {
  /** It was made of these threads and places. */
  const off = (name: string, why: DismissedRow['why'], group: string, threads: string[] = [], places: string[] = []): DismissedRow => ({ name, why, group, threads, places: places.map((id) => ({ id, part: null, main: true })) });

  it('is named in the question, with the IDs of what a wrong one was made of, and nothing of a hidden group', async () => {
    const { question } = await askPlan(studio(), (ids) => ids.same(), { hidden: new Set(['clinic']), dismissed: [
      off('Old beta', 'out_of_date', 'products'), off('Village things', 'wrong', 'products', ['Studio:dentist', 'Studio:gone'], ['repository:github.com/studio/tally']), off('Old records', 'out_of_date', 'clinic'),
    ] });
    const { dismissed, list } = dataOf(question);
    const [dentist, tally] = [list.find(({ name }) => name === 'Village dentist')!.threads!, list.find(({ name }) => name === 'Tally')!.repositories!].map((all) => Object.keys(all)[0]);
    expect(dismissed).toEqual({ over: ['Old beta'], wrong: [{ name: 'Village things', had: expect.arrayContaining([dentist, tally]) }] });
    expect(question).not.toContain('Old records');
    expect([question, (await askPlan(studio(), (ids) => ids.same())).question].map((text) => text.includes('"dismissed" is'))).toEqual([true, false]);
  });

  it('gives its name to nothing else in its group', async () => {
    const say = into('Contoso', 'Online shop', 'Shop');
    expect((await askPlan(busy(), say, { dismissed: [off('Online Shop', 'out_of_date', 'found:contoso')] })).list).toEqual(BY_RULES);
    expect((await askPlan(busy(), say, { dismissed: [off('Online Shop', 'out_of_date', 'found:northwind')] })).list.Contoso).toEqual(['Newsletter', 'Online shop']);
  });

  it('takes little room, also when it is much', async () => {
    const many = Array.from({ length: 400 }, (_, i) => off(`Finished work number ${i} with a long name`, 'out_of_date', 'found:contoso'));
    const { dismissed } = dataOf((await askPlan(busy(), (ids) => ids.same(), { dismissed: many })).question);
    expect(dismissed!.over![0]).toBe('Finished work number 0 with a long name');
    expect(JSON.stringify(dismissed).length).toBeLessThanOrEqual(QUESTION_CHARS * 0.05);
  });
});
