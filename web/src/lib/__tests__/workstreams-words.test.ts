import { describe, expect, it } from 'vitest';
import {
  dismissedWords, faceLetters, lookingWords, looseLine, movedWords, namesInShort, partWords, pillWords, statusLine, taskState, waitWords,
} from '@/lib/workstreams-words';
import { NOW, ago, pill, place, row, task, waitsOn } from './work-builders';

const bare = { places: [], status: null, counts: { threads: 700, tasks: 0, pullRequests: 0 } };

describe('the words of a workstream', () => {
  it('takes the sentence of the server, and else says what is open', () => {
    expect(statusLine(row('shop', 'north'), NOW)).toBe('It goes on.');
    expect(statusLine(row('shop', 'north', { status: null, counts: { threads: 1, tasks: 3, pullRequests: 0 } }), NOW)).toBe('Three tasks are open.');
    expect(statusLine(row('shop', 'north', { status: null, counts: { threads: 1, tasks: 0, pullRequests: 1 } }), NOW)).toBe('One pull request is open.');
    expect(statusLine(row('shop', 'north', { status: null, counts: { threads: 1, tasks: 14, pullRequests: 2 } }), NOW)).toBe('14 tasks and two pull requests are open.');
    expect(statusLine(row('shop', 'north', { status: null }), NOW)).toBe('Nothing is open.');
  });

  it('says when one without a place, a task or a pull request last moved', () => {
    expect(statusLine(row('talk', 'north', { ...bare, movedAt: ago(3) }), NOW)).toBe('Last moved 3 hours ago.');
    expect(statusLine(row('talk', 'north', { ...bare, movedAt: null }), NOW)).toBe('Nothing is open.');
    expect(movedWords(null, NOW)).toBe('');
  });

  it('writes two people in full and counts from three on', () => {
    expect([[], ['Theo'], ['Theo', 'Mira'], ['Theo', 'Mira', 'Dana', 'Noor']].map(namesInShort)).toEqual(['', 'Theo', 'Theo and Mira', 'Theo and 3 others']);
  });

  it('holds a large number of loose things in one short line', () => {
    expect(looseLine({ tasks: 120, pullRequests: 125 })).toBe('120 tasks and 125 pull requests');
    expect(looseLine({ tasks: 1, pullRequests: 0 })).toBe('1 task');
  });

  it('gives two people with the same first letter different faces', () => {
    expect([faceLetters('Theo'), faceLetters('Tom'), faceLetters('Priya Raman'), faceLetters('')]).toEqual(['Th', 'To', 'PR', '?']);
    // Marta and Marlon share three letters, so the fourth has to tell them apart
    const beside = ['Marta', 'Marlon'];
    expect(beside.map((name) => faceLetters(name, beside))).toEqual(['Mt', 'Ml']);
    expect(faceLetters('Theo', ['Theo', 'Mira'])).toBe('Th');
    // One name is the start of the other
    expect(['Dan', 'Dana'].map((name) => faceLetters(name, ['Dan', 'Dana']))).toEqual(['Da', 'Dn']);
  });
});

describe('the words of the list', () => {
  it('says why one is gone, and which one a duplicate went to as long as that has a name', () => {
    const nameOf = (id: string) => (id === 'shop' ? 'Online shop' : undefined);
    expect(dismissedWords({ why: 'out_of_date', of: null }, nameOf)).toBe('Out of date');
    expect(dismissedWords({ why: 'duplicate', of: 'shop' }, nameOf)).toBe('Part of “Online shop”');
    expect(dismissedWords({ why: 'duplicate', of: 'gone' }, nameOf)).toBe('Duplicate');
  });

  it('says what a look does, and nothing once it is done', () => {
    expect(lookingWords({ state: 'asking', plan: 'Studio Max' })).toEqual({ short: 'Sorting', long: 'Studio Max is sorting your work. Go on, the list changes when it is done.' });
    expect(lookingWords({ state: 'asking', plan: null })?.long).toMatch(/^Your plan is sorting/);
    expect(lookingWords({ state: 'reading', plan: null })?.short).toBe('Looking again');
    expect(lookingWords({ state: 'done', plan: 'Studio Max' })).toBeNull();
  });
});

describe('the words of a task and a pull request', () => {
  it('names the late day, a day that comes soon, and else the state', () => {
    expect(taskState(task('A-1', 'x', { dueDate: '2026-12-22' }), NOW)).toEqual({ text: 'Late since Tuesday', tone: 'late' });
    expect(taskState(task('A-1', 'x', { dueDate: '2026-12-24' }), NOW)).toEqual({ text: 'Due today', tone: 'soon' });
    expect(taskState(task('A-1', 'x', { dueDate: '2026-12-26' }), NOW)).toEqual({ text: 'Due on Saturday', tone: 'plain' });
    expect(taskState(task('A-1', 'x', { dueDate: '2027-01-20' }), NOW)).toEqual({ text: 'To do', tone: 'plain' });
    expect(taskState(task('A-1', 'x', { dueDate: '2026-12-22', stateGroup: 'completed', stateName: 'Done' }), NOW)).toEqual({ text: 'Done', tone: 'plain' });
  });

  it('says who has to review in the words of the page', () => {
    expect([pill('review_by_you'), waitsOn('Theo'), waitsOn('Theo', 'Mira'), waitsOn('Theo', 'Mira', 'Dana'), pill('ready_to_merge')].map(pillWords))
      .toEqual(['Review by you', 'Waits on Theo', 'Waits on Theo and Mira', 'Waits on Theo and 2 others', 'Ready to merge']);
  });

  it('never claims a whole project when only a part of it belongs here', () => {
    expect(partWords(place('p', 'Operations', { kind: 'linear', part: { by: 'start', text: 'Prices' }, shared: true }))).toBe('Tasks that start with “Prices:”');
    expect(partWords(place('p', 'Operations', { kind: 'linear', part: { by: 'chosen', text: null }, shared: true }))).toBe('Some of its tasks');
    expect(partWords(place('p', 'northwind/shop', { shared: true }))).toBe('Other workstreams use it too');
    expect(partWords(place('p', 'northwind/shop'))).toBeNull();
  });

  it('says what waits, on whom, and since when it stands still', () => {
    const wait = { text: 'Gift cards', ref: '#209', url: null, about: null };
    expect(waitWords({ ...wait, on: 'you', kind: 'review', since: ago(2) }, NOW)).toEqual({ title: 'Review: Gift cards', meta: '#209 · last moved 2 hours ago', late: false });
    expect(waitWords({ ...wait, on: 'Theo', kind: 'review', since: null }, NOW)).toEqual({ title: 'Theo reviews: Gift cards', meta: '#209', late: false });
    expect(waitWords({ ...wait, on: 'you', kind: 'late', ref: null, since: '2026-12-22' }, NOW)).toEqual({ title: 'Gift cards', meta: 'Was due on Tuesday', late: true });
    expect(waitWords({ ...wait, on: 'Dana', kind: 'answer', since: ago(72) }, NOW).title).toBe('Dana: Gift cards');
  });
});
