import { BRAND } from '@dusk/shared';
import { describe, expect, it } from 'vitest';
import { arrangeWork, countsText, hiddenText, listed, looseText, matches, missingText, sameName, threadsText, toolTexts } from '../work-words';
import { foundWork, group, workstream } from './found-work';

describe('found workstreams in words', () => {
  it('counts only what there is', () => {
    expect(countsText({ threads: 12, pullRequests: 4, tasks: 6 })).toBe('12 threads · 4 pull requests · 6 tasks');
    expect(countsText({ threads: 1, pullRequests: 0, tasks: 1 })).toBe('1 thread · 1 task');
    expect(countsText({ threads: 0, pullRequests: 0, tasks: 0 })).toBe('Nothing open');
    expect(looseText({ tasks: 1, pullRequests: 2 })).toBe('1 task and 2 pull requests without a workstream');
    expect(looseText({ tasks: 0, pullRequests: 0 })).toBeNull();
  });

  it('says which threads count as long as a number of threads shows', () => {
    const shown = (threads: number, hidden = false) => arrangeWork(foundWork({
      workstreams: [workstream('w1', 'g1', 'Billing', { counts: { threads, tasks: 2, pullRequests: 0 }, hidden }), workstream('w2', 'g1', 'Hiring')],
    })).shown;
    expect(threadsText(shown(1))).toBe('Only your own open threads count, not settled ones or those that agents started.');
    expect([threadsText(shown(0)), threadsText(shown(3, true)), threadsText([])]).toEqual([null, null, null]);
  });

  it('names machines and tools whose work is not there, in one line for each thing that helps', () => {
    expect([listed([]), listed(['Studio']), listed(['Studio', 'Laptop']), listed(['Studio', 'Laptop', 'Tower'])])
      .toEqual(['', 'Studio', 'Studio and Laptop', 'Studio, Laptop and Tower']);
    expect(missingText([])).toBeNull();
    expect(missingText(['Studio'])).toBe('Studio has not sent its threads yet. Its work comes in as soon as they are here.');
    expect(missingText(['Studio', 'Tower'])).toBe('Studio and Tower have not sent their threads yet. Their work comes in as soon as they are here.');
    const tools = { configured: ['github', 'linear', 'plane'] as const, syncedAt: null };
    expect(toolTexts({ ...tools, configured: [...tools.configured], unavailable: [] })).toEqual([]);
    // A tool that waits for a new sign-in is not read again by itself, so nothing says that it is.
    expect(toolTexts({ ...tools, configured: [...tools.configured], unavailable: ['linear', 'plane'], signedOut: ['linear'] })).toEqual([
      'Linear waits for a new sign-in. The work from there may be old or missing.',
      `Plane could not be read just now. The work from there may be old or missing. ${BRAND.name} tries again by itself.`,
    ]);
  });

  it('keeps the server\'s order, leaves out what is empty, and puts what is hidden to one side', () => {
    const work = foundWork({
      groups: [group('g2', 'Studio'), group('g1', 'Northwind'), group('g3', 'Empty'), group('g4', 'Loose', { loose: { tasks: 2, pullRequests: 0 } }), group('g5', 'Old', { hidden: true })],
      workstreams: [
        workstream('b', 'g1', 'Billing'), workstream('a', 'g1', 'Online store'), workstream('c', 'g1', 'Archive', { hidden: true }),
        workstream('d', 'g2', 'Hiring'), workstream('e', 'g5', 'Old one', { hidden: true }), workstream('f', 'g5', 'Old two'),
      ],
    });
    const { shown, hidden } = arrangeWork(work);
    expect(shown.map((one) => [one.group.name, ...one.rows.map((row) => row.name)])).toEqual([['Studio', 'Hiring'], ['Northwind', 'Billing', 'Online store'], ['Loose']]);
    // A hidden group goes with everything in it, so what is in it is not counted a second time.
    expect(hidden.groups.map((one) => [one.group.name, one.rows.length])).toEqual([['Old', 2]]);
    expect(hidden.workstreams.map((one) => one.name)).toEqual(['Archive']);
    expect(hiddenText(hidden)).toBe('1 group and 1 workstream hidden');
    expect(hiddenText({ groups: [], workstreams: [] })).toBeNull();
  });

  it('takes two names for the same, and finds one by a part of it, whatever their case', () => {
    expect(sameName(' Online Store ', 'online store')).toBe(true);
    expect(sameName('Online store', 'Online stores')).toBe(false);
    expect(matches('Online store', ' STORE ')).toBe(true);
    expect(matches('Online store', '')).toBe(true);
    expect(matches('Online store', 'billing')).toBe(false);
  });
});
