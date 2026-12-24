import { BRAND } from '@dusk/shared';
import { describe, expect, it } from 'vitest';
import { group, row } from '@/lib/__tests__/work-builders';
import { arrangeWork, awayText, countsText, missingText, noteText, reasonText, threadsText, toolTexts, whyNoPlan, wordsFor, type WorkView } from '../work-step';
import { dismissed, foundWork } from './work-server';

describe('the Workstreams step in words', () => {
  it('counts only what there is', () => {
    expect(countsText({ threads: 12, pullRequests: 4, tasks: 6 })).toBe('12 threads · 4 pull requests · 6 tasks');
    expect(countsText({ threads: 1, pullRequests: 0, tasks: 1 })).toBe('1 thread · 1 task');
    expect(countsText({ threads: 0, pullRequests: 0, tasks: 0 })).toBe('Nothing open');
  });

  it('says which threads count as long as a number of threads shows', () => {
    const text = (threads: number, hidden = false) => threadsText(arrangeWork(foundWork({
      groups: [group('g1', 'Northwind', { hidden })], workstreams: [row('w1', 'g1', { counts: { threads, tasks: 2, pullRequests: 0 } })],
    })).shown);
    expect(text(1)).toBe('Only your own open threads count, since they say what you work on. Settled ones and those that agents started stay out.');
    expect([text(0), text(3, true), threadsText([])]).toEqual([null, null, null]);
  });

  it('names machines and tools whose work is not there, in one line for each thing that helps', () => {
    expect(missingText([])).toBeNull();
    expect(missingText(['Studio'])).toBe('Studio has not sent its threads yet. Until then its work may be old or missing.');
    expect(missingText(['Studio', 'Laptop', 'Tower'])).toBe('Studio, Laptop and Tower have not sent their threads yet. Until then their work may be old or missing.');
    const tools = { configured: ['github' as const, 'linear' as const, 'plane' as const], syncedAt: null };
    expect(toolTexts({ ...tools, unavailable: [] })).toEqual([]);
    // A tool that waits for a new sign-in is not read again by itself, so nothing says that it is.
    expect(toolTexts({ ...tools, unavailable: ['linear', 'plane'], signedOut: ['linear'] })).toEqual([
      'Linear waits for a new sign-in. The work from there may be old or missing.',
      `Plane could not be read just now. The work from there may be old or missing. ${BRAND.name} tries again by itself.`,
    ]);
    expect(toolTexts({ ...tools, unavailable: ['linear', 'plane'], signedOut: ['linear', 'plane'] })).toEqual([
      'Linear and Plane wait for a new sign-in. The work from there may be old or missing.',
    ]);
  });

  it('writes a note as whole sentences', () => {
    expect(noteText({ title: '“Billing” is back' })).toBe('“Billing” is back.');
    expect(noteText({ title: 'It could not be moved', description: 'The list is gone. Try again?' })).toBe('It could not be moved. The list is gone. Try again?');
  });

  it('blames no plan while one sorted the list, or while nobody can tell yet', () => {
    const sorted = foundWork().finding;
    const byRules = { ...sorted, by: 'rules' as const, plan: null };
    const why = (finding: typeof sorted, without: boolean, ended: typeof sorted | null = finding) => reasonText(whyNoPlan(finding, ended, without), ended ?? finding, without ? null : 'Studio Max');
    expect([why(sorted, true), why(sorted, false), why({ ...byRules, by: null }, true), why(byRules, false)]).toEqual([null, null, null, null]);
    // Dusk does not say why, and setup knows that nobody picked one.
    const WITHOUT = `Without a plan, ${BRAND.name} can only sort by T3 project. You can add one later in Settings.`;
    expect(why(byRules, true)).toBe(WITHOUT);
    // That there was no T3 for one is nothing to say. Where there is one by now, one can be picked.
    expect([why({ ...byRules, reason: 'no_t3' }, false), why({ ...byRules, reason: 'no_t3', note: 'There is no T3 here.' }, true)]).toEqual([null, WITHOUT]);
    // It says why, and that counts.
    expect(why({ ...byRules, reason: 'not_agreed' }, true)).toBe('Your plan sorts your work as soon as you agree to it. Until then the list goes by T3 project.');
    // The next look has dropped the note of the last one and kept its reason
    const [gone, again] = [{ ...byRules, reason: 'no_plan' as const, note: 'Studio Max is no longer in T3.' }, { ...byRules, state: 'reading' as const, reason: 'no_plan' as const }];
    expect(why(again, false, gone)).toBe('Studio Max is no longer in T3. For now the list goes by T3 project.');
    // A reason from before this visit can be over, since the person may have picked a plan meanwhile.
    expect([why(again, false, null), why(again, true, null)]).toEqual([null, WITHOUT]);
    expect(why({ ...again, state: 'asking' }, true, gone)).toBeNull();
    // One sorted it before, and that list stands while none can sort it again.
    const [before, FULL] = [{ ...sorted, state: 'failed' as const }, 'Studio Max is out of room until 18:00, so it did not sort your work.'];
    expect(why({ ...before, reason: 'no_room', note: FULL }, false)).toBe(`${FULL} This is the list from before.`);
    expect(why({ ...before, reason: 'no_plan', note: 'No plan is picked to sort your work.' }, true)).toBe('No plan is picked to sort your work. This is the list from before.');
    // The one that waits for a yes can be another one than the one that sorted it
    expect(why({ ...before, plan: 'Dana Pro', reason: 'not_agreed' }, false)).toBe('Studio Max sorts your work as soon as you agree to it. This is the list from before.');
  });

  it('names what it looks through, and no threads to somebody who has none', () => {
    const looks = (['here', 'elsewhere', 'none'] as const).map((t3) => wordsFor('finding', true, null, t3).copy);
    expect(looks[0]).toBe(`${BRAND.name} looks through your threads, projects, pull requests and tasks. You can go on, the list fills by itself.`);
    expect(looks[1]).toBe(looks[0]);
    expect(looks[2]).toBe(`${BRAND.name} looks through your pull requests and tasks. You can go on, the list fills by itself.`);
  });

  it('tells nobody to press a button that a replay does not have', () => {
    const views: WorkView[] = ['loading', 'unread', 'finding', 'unfound', 'empty', 'cleared', 'list'];
    for (const view of views) expect(wordsFor(view, false, null, 'here').copy).not.toMatch(/Look again|Press a name|cross|dots/);
    // While a plan sorts, a name that somebody changes can still change under them.
    expect(wordsFor('list', true, 'Studio Max', 'here').copy).toBe('Studio Max is still sorting, so names and groups can change in a moment. You can go on.');
  });
});

describe('what the Workstreams step shows', () => {
  it("keeps the server's order, leaves out what is empty, and puts to one side what the person took out", () => {
    const { shown, away } = arrangeWork(foundWork({
      groups: [group('g2', 'Studio'), group('g1', 'Northwind'), group('g3', 'Empty'), group('g4', 'Loose', { loose: { tasks: 2, pullRequests: 0 } }), group('g5', 'Old', { hidden: true }), group('g6', 'Gone', { hidden: true })],
      workstreams: [row('Billing', 'g1'), row('Online store', 'g1'), row('Hiring', 'g2'), row('Old one', 'g5'), row('Old two', 'g5')],
      dismissed: [
        dismissed('d1', 'g1', 'Archive'), dismissed('d2', 'g5', 'Shop', { why: 'duplicate', of: 'Online store' }),
        // What it was a part of can be gone, and so can its group
        dismissed('d3', 'g9', 'Old shop', { why: 'duplicate', of: 'gone' }), dismissed('d4', 'g2', 'Both', { why: 'wrong' }), dismissed('d5', 'g1', 'Second', { why: 'duplicate', of: 'd1' }),
      ],
    }));
    expect(shown.map((one) => [one.group.name, ...one.rows.map(({ name }) => name)])).toEqual([['Studio', 'Hiring'], ['Northwind', 'Billing', 'Online store'], ['Loose']]);
    expect(away.dismissed.map(({ one, what }) => `${one.name}: ${what}`)).toEqual([
      'Archive: Northwind · Out of date', 'Shop: Old · Part of “Online store”', 'Old shop: Duplicate', 'Both: Studio · Wrong', 'Second: Northwind · Part of “Archive”',
    ]);
    // A hidden group with nothing in it is not worth a line either
    expect(away.groups.map(({ one, what }) => `${one.name}: ${what}`)).toEqual(['Old: Group with 2 workstreams']);
    expect(awayText(away)).toBe('5 dismissed and 1 hidden group');
    expect(awayText({ ...away, groups: [] })).toBe('5 dismissed');
    expect(awayText({ dismissed: [], groups: [] })).toBeNull();
  });
});
