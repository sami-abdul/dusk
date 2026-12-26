import { describe, expect, it } from 'vitest';
import type { WorkstreamWait } from '@/lib/types';
import {
  briefWaitWords, dismissedWords, faceLetters, leftWords, lookWords, lookingWords, looseLine, movedWords, namesInShort, partWords, pullWords, statusLine, taskState, waitLineWords,
  waitWords,
} from '@/lib/workstreams-words';
import { onTheirClock } from '@/lib/workstreams-need';
import { NOW, ago, need, piece, pill, place, pull, row, task, waitsOn } from './work-builders';

const bare = { places: [], status: null, counts: { threads: 700, tasks: 0, pullRequests: 0 } };

describe('the words of a workstream', () => {
  it('takes the sentence of the server, and else says what is open', () => {
    expect(statusLine(row('shop', 'north'), NOW)).toBe('It goes on.');
    expect(statusLine(row('shop', 'north', { status: null, counts: { threads: 1, tasks: 3, pullRequests: 0 } }), NOW)).toBe('Three tasks are open.');
    expect(statusLine(row('shop', 'north', { status: null, counts: { threads: 1, tasks: 0, pullRequests: 1 } }), NOW)).toBe('One pull request is open.');
    expect(statusLine(row('shop', 'north', { status: null, counts: { threads: 1, tasks: 14, pullRequests: 2 } }), NOW)).toBe('14 tasks and two pull requests are open.');
    expect(statusLine(row('shop', 'north', { status: null }), NOW)).toBe('Nothing is open.');
    const tomorrow = { what: 'Free space', now: false, day: '2026-12-25', at: '2026-12-25T09:00:00.000Z', is: 'by' as const, card: 'c1', about: null, url: null };
    expect(statusLine(row('docs', 'north', { status: null, asks: 1, askCards: ['c1'], nextNeeded: tomorrow }), NOW)).toBe('Nothing is open for today.');
    // Once the viewer's clock crosses midnight into that day, never contradict "Needs you today" with "Nothing is open for today.".
    const nextMorning = Date.parse('2026-12-25T02:00:00.000Z');
    expect(statusLine(row('docs', 'north', { status: null, asks: 1, askCards: ['c1'], nextNeeded: tomorrow }), nextMorning)).toBe('One question waits for you.');
    expect(statusLine(row('docs', 'north', { status: 'Nothing is open for today.', asks: 1, askCards: ['c1'], nextNeeded: tomorrow }), nextMorning)).toBe('One question waits for you.');
  });

  it('counts each open card once, only when it is due by the viewer’s day', () => {
    const friday = need('Which region?', { card: 'first', day: '2026-12-25' });
    const saturday = need('Which colour?', { card: 'second', day: '2026-12-26' });
    const work = row('docs', 'north', {
      status: null, asks: 2, askCards: ['first', 'second'], nextNeeded: friday, thenNeeded: [saturday],
    });
    const line = (day: number, from = work) => {
      const midnight = new Date(2026, 11, day).getTime();
      return statusLine(onTheirClock(from, midnight), midnight);
    };
    expect(line(24)).toBe('Nothing is open for today.');
    expect(line(25)).toBe('One question waits for you.');
    expect(line(26)).toBe('Two questions wait for you.');
    // A second need on the same card and a card put off until this morning add no open cards.
    expect(line(25, { ...work, thenNeeded: [
      { ...friday, what: 'Which currency?' }, { ...friday, card: 'put-off', is: 'from' }, saturday,
    ] })).toBe('One question waits for you.');
  });

  it('says what is finished in place of the status, unless a question comes first', () => {
    const finished = [piece('flow', 'The booking flow'), piece('list', 'The price list')];
    expect(statusLine(row('shop', 'north', { standing: 'done', finished }), NOW)).toBe('The booking flow');
    expect(statusLine(row('shop', 'north', { standing: 'needs_you', finished }), NOW)).toBe('It goes on.');
  });

  it('names what a press opens to look at something finished', () => {
    const at = ['https://github.com/northwind/shop-web/pull/209/files', 'https://git.example.com/web/-/merge_requests/7', 'https://www.shop.example.com/gifts?step=2'];
    expect(at.map(lookWords)).toEqual(['Open pull request #209', 'Open pull request #7', 'Open shop.example.com']);
  });

  it('says what became of words whose box is gone, with one full stop where the name of the work brings its own', () => {
    const what = 'Invoices can be exported.';
    expect(leftWords({ what, sent: 'no' })).toBe('You began to write about “Invoices can be exported”. That is off the list by now, so it cannot go out from here.');
    expect(leftWords({ what, sent: 'refused' })).toBe('What you wrote about “Invoices can be exported” did not reach the agent. That is off the list by now, so it cannot go out from here.');
    expect(leftWords({ what: null, sent: 'maybe' })).toBe('What you wrote about something finished may have reached the agent. Look in its thread before you use it again.');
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

  it('says how a pull request stands, whose turn it is first, by the names of the page, and when it last moved', () => {
    const own = { ...pull(209, 'Gift cards', [waitsOn('theolindqvist'), pill('checks_failing'), pill('review_by_you')]), movedAt: ago(72) };
    const wait = { kind: 'review' as const, text: own.title, ref: '#209', since: ago(72), url: own.url, about: null };
    expect(pullWords(own, [{ ...wait, on: 'you' }, { ...wait, on: 'Theo' }], NOW)).toBe("Waiting on your review, waiting on Theo's review, tests failing, last moved on Monday");
    expect(pullWords({ ...own, movedAt: null }, ['Theo', 'Mira', 'Dana'].map((on) => ({ ...wait, on })), NOW)).toBe('Waiting on your review, waiting on reviews by Theo and 2 others, tests failing');
    // The one that GitHub names is the person, so it waits on nobody else
    expect([own, pull(1, 'x', [waitsOn('Dana Reyes')])].map((one) => pullWords({ ...one, movedAt: null }, [{ ...wait, on: 'you' }], NOW))).toEqual(['Waiting on your review, tests failing', 'Needs a review']);
    expect(pullWords({ ...pull(1, 'x', []), movedAt: ago(2) }, [], NOW)).toBe('Open, last moved 2 hours ago');
    expect([[pill('ready_to_merge')], [pill('changes_requested'), pill('conflicts')], [pill('open')], []].map((pills) => pullWords(pull(1, 'x', pills), [], NOW)))
      .toEqual(['Ready to merge', 'Changes asked for, merge conflict', 'Open', 'Open']);
  });

  it('says how something stands that waits, in a line of its own and beside its title', () => {
    const wait = { text: 'Gift cards', ref: '#209', url: null, about: null };
    const both = (more: Partial<WorkstreamWait>) => {
      const one: WorkstreamWait = { ...wait, on: 'you', kind: 'review', since: ago(2), ...more };
      return [waitLineWords(one, NOW), briefWaitWords(one, NOW)];
    };
    expect(both({})).toEqual(['Waiting on your review, last moved 2 hours ago', 'Your review, moved 2 hours ago']);
    expect(both({ kind: 'answer', since: null })).toEqual(['Waiting on you', 'Your answer']);
    expect(both({ kind: 'late', since: '2026-12-22' })).toEqual(['Was due on Tuesday', 'Was due on Tuesday']);
    expect(both({ kind: 'due', since: '2026-12-24' })).toEqual(['Due today', 'Due today']);
    expect(both({ on: 'Theo' })[0]).toBe("Waiting on Theo's review, last moved 2 hours ago");
    expect(both({ on: 'Dana', kind: 'answer' })[0]).toBe('Waiting on Dana, last moved 2 hours ago');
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
