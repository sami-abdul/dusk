import { readFileSync } from 'node:fs';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_BUILDS } from '@dusk/shared';
import {
  NOW, agent, ago, answer, build, detailOf, fromApp, group, hold, module, need, piece, pill, place, pull, question, review, row, stands, task, waitsOn,
} from '@/lib/__tests__/work-builders';
import { T3State } from '@/lib/open-in-t3';
import type { FoundWorkstream, FoundWorkstreamDetail, T3Health, WorkstreamsAnswer } from '@/lib/types';
import { GroupPanel } from '../GroupPanel';
import { WorkItems } from '../WorkItems';
import { isGreen } from '../WorkMarks';
import { WorkPanel } from '../WorkPanel';
import { WorkRow } from '../WorkRow';
import { WorkstreamsPage, forgetWorkPageForTest } from '../WorkstreamsPage';

const nothing = () => {};
const text = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, '|').replaceAll('&amp;', '&').replaceAll('&#x27;', "'").replaceAll(/[| ]*\|[| ]*/g, '|');

function page(of: WorkstreamsAnswer, more: Partial<ComponentProps<typeof WorkstreamsPage>> = {}) {
  const work = { answer: of, round: 1, failed: false, reading: false, checking: false, asking: false, again: nothing, checkNow: nothing, sort: nothing, change: vi.fn() };
  return renderToStaticMarkup(<WorkstreamsPage work={work} commit={{ current: null }} workspaceFilter="all" nowMs={NOW} {...more} />);
}
const rowOf = (html: string, id: string) => text(html.slice(html.indexOf(`data-work-row="${id}"`)).split('</article>')[0]);
const panelOf = (props: Partial<ComponentProps<typeof WorkPanel>> & Pick<ComponentProps<typeof WorkPanel>, 'row'>) =>
  renderToStaticMarkup(<WorkPanel detail={detailOf(props.row)} failed={false} onRetry={nothing} nowMs={NOW} part={null} onPart={nothing} {...props} />);

const groups = [group('north', 'Northwind', { loose: { tasks: 120, pullRequests: 125 } }), group('harbor', 'Harbor Studio'), group('old', 'Old projects', { hidden: true })];
const shop = row('shop', 'north', {
  name: 'Online shop', standing: 'needs_you', status: 'Two reviews wait for you.', next: { text: 'Review the checkout', url: 'https://example.com/pull/214' },
  asks: 2, askCards: ['card-1', 'card-2'], nextNeeded: need('Which day should it go live?', { now: true, card: 'card-1' }), movedAt: ago(3),
});
const some = answer(groups, [
  shop, row('stores', 'north', { name: 'Store finder', standing: 'quiet' }), row('prices', 'north', { name: 'Price list', standing: 'quiet' }),
  row('security', 'harbor', { name: 'Security', pinned: true }),
  row('talk', 'harbor', { name: 'Talk in Lisbon', places: [], status: null, counts: { threads: 4, tasks: 0, pullRequests: 0 }, movedAt: ago(3) }),
]);

beforeEach(() => forgetWorkPageForTest());

describe('the list', () => {
  it('says how a workstream stands, what comes next, when it needs the person, and both people who hold one up in full', () => {
    const html = rowOf(page(some), 'shop');
    expect(html).toContain('|Online shop|Two reviews wait for you.|Next|Review the checkout|Needs you now|:|Which day should it go live?|');
    expect(rowOf(page(some), 'talk')).toContain('|Moving|');
    expect(rowOf(page(some), 'talk')).toContain('|Nothing for you|');
    expect(html).not.toContain('Waits on');
    expect(html).toContain('|3h|');
    const halted = row('menu', 'north', { name: 'Menu', standing: 'waiting', status: 'Everything waits for two reviews.', waitsOn: ['Theo', 'Tamara'] });
    // Theo and Tamara start with the same letter
    expect(rowOf(page(answer(groups, [halted])), 'menu')).toContain('|Menu|Th|Ta|Waits on Theo and Tamara|Everything waits for two reviews.|Nothing for you|');
  });

  it('says a question once, also where the server names it as the next step', () => {
    const asked = { ...shop, next: { text: `Answer: ${shop.nextNeeded!.what}`, url: null } };
    expect(rowOf(page(answer(groups, [asked])), 'shop')).toContain('|Online shop|Two reviews wait for you.|Needs you now|:|Which day should it go live?|');
    const typed = { ...shop, next: { text: 'Answer: • Which day should it go live?', url: null }, nextNeeded: need('• Which day should it go live?', { now: true }) };
    expect(rowOf(page(answer(groups, [typed])), 'shop')).not.toContain('|Next|');
    // What is to be done with a pull request is more than its title
    const merge = { ...shop, next: { text: 'Merge: New checkout', url: null }, nextNeeded: need('New checkout', { now: true }) };
    expect(rowOf(page(answer(groups, [merge])), 'shop')).toContain('|Next|Merge: New checkout|Needs you now|:|New checkout|');
  });

  it('has an arrow for the tasks and a button for the pull requests, each only where there are some', () => {
    const [act, held] = [{ onOpen: nothing, onFold: nothing, onPulls: nothing, onNeed: nothing, onNear: nothing, onMenu: nothing, onNamed: nothing, registerItem: nothing }, { held: false, naming: false, drags: false }];
    const line = (counts: { tasks: number; pullRequests: number }, open: boolean | null = false, pulls = false, more: Partial<FoundWorkstream> = {}) =>
      renderToStaticMarkup(<WorkRow hit={{ row: { ...shop, ...more, counts: { threads: 1, ...counts } }, found: null }} index={0} chosen={pulls} open={open} pulls={pulls} groupName={null} nowMs={NOW} {...held} {...act} />);
    const both = line({ tasks: 7, pullRequests: 1 });
    expect(both).toMatch(/class="work-arrow" aria-expanded="false" aria-label="7 tasks of Online shop"/);
    expect(both).toMatch(/data-work-pulls="1" aria-pressed="false" aria-label="1 pull request of Online shop"/);
    expect(line({ tasks: 7, pullRequests: 1 }, true, true)).toMatch(/aria-expanded="true".*aria-pressed="true"/);
    // On a phone nothing unfolds
    expect(line({ tasks: 7, pullRequests: 1 }, null)).not.toContain('work-arrow');
    expect(line({ tasks: 0, pullRequests: 0 })).not.toMatch(/work-arrow|data-work-pulls/);
    // Merged ones and a thread at work can be seen there too, and the button has no number then
    const lately = (stages: Partial<FoundWorkstream['stages']>) => line({ tasks: 0, pullRequests: 0 }, false, false, { stages: { ...NO_BUILDS, ...stages } });
    expect(lately({ landed: 3 })).toMatch(/data-work-pulls="0" aria-pressed="false" aria-label="Pull requests of Online shop" title="Show what was merged"/);
    expect(lately({ running: 1, landed: 3 })).toContain('title="Show what is at work"');
    // Once the last task is done, an open row can still be folded
    expect(line({ tasks: 0, pullRequests: 0 }, true)).toMatch(/class="work-arrow" aria-expanded="true" aria-label="Tasks of Online shop"/);
  });

  it('says how far one is, or what is known in the place of that', () => {
    const progress = { all: 22, done: 14, review: 3, moving: 1 };
    const html = page(answer(groups, [{ ...shop, progress }, row('menu', 'north', { counts: { threads: 1, tasks: 0, pullRequests: 2 }, stages: { ...NO_BUILDS, review: 2, landed: 5 } })]));
    expect(rowOf(html, 'shop')).toContain('|14 of 22|done|, 3 in review|, 1 in progress|');
    expect(html).toContain('title="14 of 22 done, 3 in review, 1 in progress"');
    expect(rowOf(html, 'menu')).toContain('|2 open, 5 merged|');
  });

  it('folds the quiet ones behind one line, and holds many loose things in another', () => {
    const html = text(page(some));
    expect(html).toContain('|2 quiet|');
    expect(html).toContain('Store finder, Price list');
    expect(html).not.toContain('|Store finder|');
    expect(html).toContain('|120 tasks and 125 pull requests|');
  });

  it('puts the group beside a pinned one, which stands outside its own', () => {
    const html = page(some);
    expect(rowOf(html, 'security')).toContain('|Moving|·|Harbor Studio|');
    expect(rowOf(html, 'talk')).not.toContain('Harbor Studio');
  });

  it('says when one without a place, a task or a pull request last moved', () => {
    expect(rowOf(page(some), 'talk')).toContain('|Last moved 3 hours ago.|');
  });

  it('shows the panel of the first one that needs the person, and unfolds nothing', () => {
    const html = page(some);
    expect(html).toContain('data-work-panel="shop"');
    expect(html).not.toContain('data-work-open');
    expect(html.match(/data-work-chosen=""/g)).toHaveLength(1);
  });

  it('keeps to the group that the app is set to, and says which groups are hidden', () => {
    expect(text(page(some))).toMatch(/\|1 hidden group\|\s*Old projects\|/);
    const one = page(some, { workspaceFilter: 'harbor' });
    expect(one).not.toContain('Online shop');
    expect(one).not.toContain('hidden group');
    const other = answer([...groups, group('empty', 'Fern & Field')], some.workstreams);
    expect(text(page(other, { workspaceFilter: 'empty', onWorkspaceFilter: nothing }))).toContain('|No work in Fern & Field yet|There is work in your other groups.|See every group|');
  });

  it('says that a group is hidden only when it is', () => {
    const gone = [row('past', 'old')];
    expect(text(page(answer([groups[2]], gone)))).toContain('|Every group is hidden|');
    expect(text(page(answer([groups[1], groups[2]], gone)))).toContain('|All of your work is hidden|');
  });

  it('has the way back at the foot in every tab once all of it is hidden', () => {
    forgetWorkPageForTest('moving');
    const html = page(answer([groups[1], groups[2]], [row('past', 'old')]));
    expect(text(html)).toContain('|Show a group again below, and its work comes up here.|');
    expect(html).toContain('data-work-away="hidden"');
    expect(page(some)).not.toContain('data-work-foot');
  });
});

describe('what left the list', () => {
  const dismissed = [
    { id: 'bills', name: 'Invoices', groupId: 'north', why: 'duplicate' as const, of: 'shop', at: ago(24) },
    { id: 'gifts', name: 'Gift finder', groupId: 'harbor', why: 'out_of_date' as const, of: null, at: ago(48) },
  ];

  it('is counted at the foot, behind one line for the dismissed ones and one for the hidden groups', () => {
    const html = page({ ...some, dismissed });
    expect(html).toContain('data-work-away="dismissed" data-count="2"');
    expect(html).toContain('data-work-away="hidden" data-count="1"');
    expect(text(html)).toMatch(/\|2 dismissed\|\s*Invoices, Gift finder\|/);
    // Not in the numbers of the tabs
    expect(html).toContain('data-work-row="shop"');
    expect(html).not.toContain('data-work-row="bills"');
  });

  it('stands with its own group when the app is set to one', () => {
    const html = text(page({ ...some, dismissed }, { workspaceFilter: 'harbor' }));
    expect(html).toMatch(/\|1 dismissed\|\s*Gift finder\|/);
    expect(text(page({ ...some, workstreams: [shop], dismissed }, { workspaceFilter: 'harbor', onWorkspaceFilter: nothing })))
      .toContain('|No work is left in Harbor Studio|What you dismissed stands below.|');
  });

  it('is there for somebody who dismissed the last one', () => {
    const html = text(page(answer([group('north', 'Northwind')], [], { dismissed })));
    expect(html).toContain('|No workstream is left|What you dismissed stands below. New work comes up here on its own.|');
    expect(html).toContain('|2 dismissed|');
  });
});

it('has no foot while the only thing in it is being sorted', () => {
  const visible = answer([groups[1]], [some.workstreams[3]], { unsorted: 3 });
  expect(page(visible)).toContain('data-work-unsorted="3"');
  expect(page({ ...visible, finding: { ...visible.finding, state: 'asking' } })).not.toContain('data-work-foot');
});

describe('what stands above and in place of the list', () => {
  const told = (finding: Partial<WorkstreamsAnswer['finding']>, tools: Partial<WorkstreamsAnswer['tools']> = {}, list = some) =>
    text(page({ ...list, finding: { ...list.finding, ...finding }, tools: { ...list.tools, ...tools } }, { onOpenPlan: nothing, onOpenConnectors: nothing }));

  it('says that the work is being sorted, and keeps the list meanwhile', () => {
    // In the title bar, because a line above the list would move all of it
    expect(told({ state: 'asking' })).toContain('|Sorting|Studio Max is sorting your work. Go on, the list changes when it is done.|');
    expect(page({ ...some, finding: { ...some.finding, state: 'asking' } })).not.toContain('data-work-note');
    expect(told({ state: 'asking' })).toContain('|Online shop|');
    expect(told({ state: 'done' })).not.toContain('sorting');
  });

  it('shows the way out when no plan sorted it', () => {
    expect(told({ state: 'failed', reason: 'no_answer', note: 'Studio Max did not answer.' })).toContain('|Studio Max did not answer. This is the list from before.|Try again|');
    expect(told({ by: 'rules', reason: 'no_plan', note: 'No plan is chosen, so this is sorted by repository.' })).toContain('|No plan is chosen, so this is sorted by repository.|Choose a plan|');
    expect(told({ by: 'rules', reason: 'off', note: 'Tidying is off.' })).toContain('|Tidying is off.|Open Settings|');
  });

  it('misses no plan where there is no T3 to have one', () => {
    const finding = { by: 'rules', plan: null, reason: 'no_t3', note: 'There is no T3 on this computer, so no plan sorts your work.' } as const;
    expect(told(finding)).toContain('|Online shop|');
    expect(page({ ...some, finding: { ...some.finding, ...finding } }, { onOpenPlan: nothing })).not.toContain('data-work-note');
    // And an empty page asks for no thread there
    expect(told(finding, { configured: [] }, answer([], []))).toContain('|No workstreams yet|Connect GitHub, Linear or Plane, and your work comes up here.|');
    expect(told(finding, {}, answer([], []))).toContain('|No workstreams yet|Start an issue or a pull request, and your work comes up here.|');
  });

  it('names the machines and tools whose work is missing or old', () => {
    expect(told({ missing: ['Studio Mac', 'Office'] })).toContain('|The threads of Studio Mac and Office have not arrived yet. Their work here may be old or missing.|');
    const html = told({}, { unavailable: ['linear', 'github'], signedOut: ['linear'], unreadable: { plane: 2 } });
    expect(html).toContain('|Linear waits for a new sign-in. What it shows here may be old.|Sign in|');
    expect(html).toContain('|GitHub could not be read just now. What it shows here may be old.|');
    expect(html).toContain('|2 open tasks from Plane could not be read. Open Plane to see them.|');
  });

  it('names a tool that is still being read once the list is there, and not while everything is', () => {
    expect(told({}, { reading: ['plane'] })).toContain('|Plane is still being read. Its work here may be old or missing.|');
    expect(told({}, { reading: ['plane', 'linear'] })).toContain('|Plane and Linear are still being read. Their work here may be old or missing.|');
    // One that could not be read before is said once.
    expect(told({}, { reading: ['plane'], unavailable: ['plane'] })).not.toContain('could not be read');
    expect(told({ state: 'reading' }, { reading: ['plane'] })).not.toContain('still being read');
    expect(told({}, { reading: [] })).not.toContain('still being read');
    expect(told({})).not.toContain('still being read');
  });

  it('says when the tools were last read, and nothing of that while none is connected', () => {
    expect(told({})).toContain('|Last checked 3 min ago|Check now|');
    expect(told({}, { syncedAt: null })).toContain('|Not checked yet|Check now|');
    // The threads of T3 come by themselves
    expect(told({}, { configured: [], syncedAt: null })).not.toMatch(/checked|Check now/);
  });

  it('has a list where a question of a thread is all there is, once the first look for work is over', () => {
    const asked = answer([group('north', 'Northwind', { nextNeeded: need('Pick a colour', { now: true }) })], []);
    expect(text(page(asked))).toContain('|Not in a workstream|Needs you now|:|Pick a colour|');
    // There is nothing else to begin with
    expect(page(asked)).toContain('data-work-panel="north"');
    const before = (state: 'never' | 'reading') => page({ ...asked, finding: { ...asked.finding, state, by: null, foundAt: null } });
    expect([text(before('never')).includes('|No workstreams yet|'), before('reading').includes('data-work-first')]).toEqual([true, true]);
  });

  it('says over the list how much is overdue and when the person is needed next, each with a press of its own', () => {
    const [late, grant] = [need('Pay the printer', { day: '2026-11-24' }), need('File the grant', { day: '2026-12-29' })];
    const over = (of: WorkstreamsAnswer) => { const html = page(of); return html.slice(html.indexOf('class="work-nextup"'), html.indexOf('role="tabpanel"')); };
    const both = over(answer(groups, [{ ...shop, nextNeeded: late, thenNeeded: [grant] }]));
    expect(text(both)).toContain('|1 overdue|Next:|Tue 29 Dec|,|Online shop|: File the grant|');
    expect(both.match(/<button/g)).toHaveLength(2);
    const [alone, none] = [{ ...shop, nextNeeded: late }, row('stores', 'north')].map((one) => over(answer(groups, [one])));
    expect(text(alone)).toContain('|1 overdue|Nothing else has a date.|');
    expect(text(none)).toContain('|Nothing needs you.|');
    expect([alone, none].map((html) => html.match(/<button/g)?.length ?? 0)).toEqual([1, 0]);
    // With every group hidden a question of no group has no place here, so nothing is said of it
    expect(page(answer(groups.map((one) => ({ ...one, hidden: true })), [row('stores', 'north')]))).not.toContain('work-nextup"');
  });

  it('says that it is still looking until the first look is through, and nothing of it beside a server of before', () => {
    const unread = page({ ...some, finding: { ...some.finding, state: 'reading', unread: true } });
    expect(rowOf(unread, 'talk')).toContain('|Still looking|');
    expect(rowOf(unread, 'shop')).toContain('|Needs you now|');
    const before = <T extends { nextNeeded: unknown; thenNeeded: unknown }>({ nextNeeded: _next, thenNeeded: _then, ...one }: T) => one as unknown as T;
    const old = page({ ...some, groups: some.groups.map(before), workstreams: some.workstreams.map(before) });
    expect(rowOf(old, 'talk')).toContain('|Talk in Lisbon|');
    expect(old).not.toMatch(/Nothing for you|Nothing needs you|work-nextup"/);
  });

  it('shows the first look, and what to do when it found nothing', () => {
    const none = answer([], []);
    const first = page({ ...none, finding: { ...none.finding, state: 'reading', by: null } });
    expect(first).toContain('data-work-first');
    expect(text(first)).toContain('|Looking through your threads, repositories and projects.|');
    expect(first).not.toContain('role="tab"');
    const empty = told({}, { configured: [] }, none);
    expect(empty).toContain('|No workstreams yet|Start a thread in T3, or connect GitHub, Linear or Plane, and your work comes up here.|');
    expect(empty).toContain('|Connect a tool|Look again|');
    expect(told({}, {}, none)).not.toContain('Connect a tool');
    // Nothing is connected, so there was nothing to look at either
    expect(told({ state: 'never', by: null, foundAt: null }, { configured: [], syncedAt: null }, none)).toContain('|No workstreams yet|Start a thread in T3, or connect GitHub, Linear or Plane, and your work comes up here.|Connect a tool|Look now|');
  });
});

describe('the panel', () => {
  it('begins with the group and with what the person wrote, and with what a tool says until then', () => {
    const about = { ...stands(shop, 'moving'), asks: 0, status: 'Theo reviews the checkout.', about: 'The shop where people order coffee.' };
    const before = page(answer(groups, [about]));
    expect(text(before)).toContain('|Online shop|Northwind|The shop where people order coffee.|Add context|Theo reviews the checkout.|');
    const after = text(page(answer(groups, [{ ...about, context: 'The new shop.\nTheo reviews.' }])));
    expect(after).toContain('|Online shop|Northwind|Context|The new shop.\nTheo reviews.|Theo reviews the checkout.|');
    expect(after).not.toContain('where people order');
    expect(after).not.toContain('Add context');
  });

  const waits = [
    { on: 'you', kind: 'review', text: 'Checkout in one step', ref: '#214', since: ago(2), url: 'https://example.com/pull/214', about: 'pull:https://example.com/pull/214' },
    { on: 'Theo', kind: 'review', text: 'Checkout in one step', ref: '#214', since: ago(2), url: 'https://example.com/pull/214', about: 'pull:https://example.com/pull/214' },
    { on: 'you', kind: 'late', text: 'Return policy page', ref: 'NW-131', since: '2026-12-22', url: null, about: 'task:nw-131' },
    { on: 'Thomas', kind: 'answer', text: 'Pictures', ref: 'NW-133', since: ago(2), url: null, about: 'task:nw-133' },
  ] as const;

  const busy = { ...shop, counts: { threads: 1, tasks: 2, pullRequests: 6 } };
  const cards = [question('card-1', 'Which day should it go live?'), question('card-2', 'Delete the old photos?')];
  const tabsIn = (html: string) => [...html.matchAll(/data-work-part-tab="(\w+)"/g)].map(([, name]) => name);
  const shownIn = (html: string) => html.match(/data-work-part="(\w+)"/)?.[1];

  it('begins with what needs the person, and says what others have to do under About', () => {
    const detail = detailOf(busy, { waits: [...waits] });
    const html = panelOf({ row: busy, detail, cards, asks: fromApp(cards) });
    expect([tabsIn(html), shownIn(html)]).toEqual([['needs', 'pulls', 'about'], 'needs']);
    expect(text(html)).toContain('|Needs you 4|');
    expect(text(html)).toContain('|Pull requests 6|');
    expect(text(html)).toContain('|Which day should it go live?|since 11:00|Delete the old photos?|since 11:00|Return policy page|NW-131|Was due on Tuesday|Checkout in one step|#214|Your review since 10:00|');
    expect(text(html)).not.toContain('Theo');
    const about = text(panelOf({ row: busy, detail, part: 'about' }));
    expect(about).toContain("|You wait for|2|Te|Checkout in one step|#214|Waiting on Theo's review since 10:00|To|Pictures|NW-133|Waiting on Thomas, last moved 2 hours ago|");
    expect(about).toContain('|Next step|Review the checkout|');
  });

  it('names what an agent needs them for on a later day, and puts the review or the task of the row first', () => {
    const grant = need('File the grant', { day: '2026-12-29', at: new Date(2026, 11, 29, 8).toISOString(), url: 'https://example.com/grant' });
    const later = { ...stands(busy, 'moving'), asks: 0, nextNeeded: grant };
    const alone = panelOf({ row: later, detail: detailOf(later) });
    expect([tabsIn(alone), shownIn(alone)]).toEqual([['needs', 'pulls', 'about'], 'needs']);
    expect(text(alone)).toContain('|Needs you 1|');
    expect(text(alone)).toContain('|File the grant|Needs you Tue 29 Dec, 08:00|');
    expect(alone).toContain('href="https://example.com/grant"');
    const task = { ...later, nextNeeded: need('Return policy page', { day: '2026-12-22', about: 'task:nw-131' }) };
    const listed = panelOf({ row: task, detail: detailOf(task, { waits: [...waits] }), needed: 'task:nw-131' });
    expect(text(listed)).toContain('|Needs you 2|');
    expect(text(listed)).toMatch(/\|Return policy page\|.*\|Checkout in one step\|/);
    // The one that the person came for is marked, and nothing is where they came for no single one
    expect(listed.match(/data-work-asked/g)).toHaveLength(1);
    expect(panelOf({ row: task, detail: detailOf(task, { waits: [...waits] }) })).not.toContain('data-work-asked');
    // What is ahead stands there beside what is late, and can be what they came for
    const both = { ...task, thenNeeded: [{ ...grant, about: 'task:nw-140' }] };
    const ahead = panelOf({ row: both, detail: detailOf(both, { waits: [...waits] }), needed: 'task:nw-140' });
    expect(text(ahead)).toContain('|Needs you 3|');
    expect(ahead).toMatch(/data-work-asked=""[^>]*>(?:(?!data-work-wait).)*File the grant/);
    expect(ahead.match(/data-work-asked/g)).toHaveLength(1);
  });

  it('lists what needs them in the order of the rows, and keeps what they came for in sight', () => {
    const grant = need('File the grant', { day: '2026-12-29', about: 'agent:grant' });
    const late = Array.from({ length: 8 }, (_, at) => ({ on: 'you', kind: 'late', text: `Task ${at + 1}`, ref: `NW-${at + 1}`, since: `2026-12-0${at + 1}`, url: null, about: `task:nw-${at + 1}` }) as const);
    const busier = { ...stands(busy, 'needs_you'), asks: 0, nextNeeded: need('Task 1', { day: '2026-12-01', about: 'task:nw-1' }), thenNeeded: [grant] };
    // The server sends them in another order, and a review has no day
    const detail = detailOf(busier, { waits: [waits[0], { ...waits[2], kind: 'due', since: '2026-12-24' }, ...late] });
    const lines = (html: string) => [...html.matchAll(/data-work-wait="you"((?:(?!data-work-wait=).)*)/gs)].map(([, line]) => ['Task', 'Return policy page', 'File the grant', 'Checkout'].find((words) => line.includes(words)));
    const page = (more: Partial<Parameters<typeof panelOf>[0]>) => panelOf({ row: busier, detail, ...more });
    expect(lines(page({}))).toEqual(Array(5).fill('Task'));
    // What they came for is the last of these, so all before it stand there too
    expect(lines(page({ needed: 'agent:grant' }))).toEqual([...Array(8).fill('Task'), 'Return policy page', 'File the grant', 'Checkout']);
  });

  it('names a question that the person put off with its day, and shows its card among the others once it was asked for', () => {
    const until = new Date(2026, 11, 28, 9).toISOString();
    const putOff = question('card-3', 'Which shade of green?', { status: 'snoozed', snoozedUntil: until });
    const later = { ...stands(busy, 'moving'), asks: 0, nextNeeded: need('Which shade of green?', { day: '2026-12-28', at: until, is: 'from', card: 'card-3' }) };
    const line = panelOf({ row: later, asks: fromApp([putOff]), onPutOff: nothing });
    expect([tabsIn(line), shownIn(line)]).toEqual([['needs', 'pulls', 'about'], 'needs']);
    expect(text(line)).toContain('|Which shade of green?|Needs you Mon 28 Dec, 09:00|');
    expect(line).toMatch(/<button[^>]*class="work-line-name"[^>]*>Which shade of green\?/);
    expect(line).not.toContain('data-card-detail');
    const open = panelOf({ row: later, cards: [cards[0], putOff], asks: fromApp([cards[0], putOff]), onPutOff: nothing });
    expect(text(open)).toContain('|Which day should it go live?|since 11:00|Which shade of green?|Mon 28 Dec, 09:00|');
    expect(text(open)).toContain('|Needs you 2|');
    // One that was dealt with here a moment ago needs nobody
    expect(tabsIn(panelOf({ row: later, asks: fromApp([{ ...putOff, status: 'done' }]) }))).toEqual(['pulls', 'about']);
  });

  it('has the question itself in it, which is the card of Needs you, and no list where it is the only one', () => {
    const [one] = cards;
    const html = panelOf({ row: busy, cards: [one], asks: fromApp([one]) });
    expect(html).toContain('data-work-asks="1"');
    expect(html).toContain('data-work-ask-card="card-1"');
    expect(html).toMatch(/data-card-detail[^>]*data-card-id="card-1"/);
    expect(html).not.toContain('data-work-ask-list');
    expect(html).toMatch(/class="work-ask-card [^]*role="region" aria-label="Conversation"/);
    const askStyles = readFileSync(new URL('../asks.css', import.meta.url), 'utf8');
    expect(askStyles).toMatch(/\.work-ask-card \[role="region"\]\[aria-label="Conversation"\][^{]*\{[^}]*mask-image:[^}]*animation-timeline: scroll\(self\)/);
    const both = panelOf({ row: busy, cards, asks: fromApp(cards) });
    expect(both.match(/data-work-ask="/g)).toHaveLength(2);
    expect(both.match(/data-card-detail/g)).toHaveLength(1);
    // Where no card can be answered, such as in a test of the list alone, there is none
    expect(panelOf({ row: busy, cards })).not.toContain('data-work-asks');
  });

  it('begins with the pull requests when nothing needs the person, has no switch where there is only one thing to see, and never shows an empty part', () => {
    const free = { ...stands(busy, 'moving'), asks: 0 };
    expect(shownIn(panelOf({ row: free }))).toBe('pulls');
    const quiet = row('stores', 'north', { standing: 'quiet' });
    expect([tabsIn(panelOf({ row: quiet })), shownIn(panelOf({ row: quiet }))]).toEqual([[], 'about']);
    const merged = panelOf({ row: { ...free, counts: { threads: 1, tasks: 2, pullRequests: 0 } }, part: 'pulls' });
    expect([tabsIn(merged), shownIn(merged)]).toEqual([['pulls', 'about'], 'pulls']);
    expect(text(merged)).toContain('|Tasks|');
  });

  it('goes by the row until it has read what waits there', () => {
    const late = { ...busy, asks: 0, nextNeeded: need('Return policy page', { day: '2026-12-22', about: 'task:nw-131' }) };
    const html = panelOf({ row: late, detail: undefined });
    expect([tabsIn(html), shownIn(html)]).toEqual([['needs', 'pulls', 'about'], 'needs']);
    expect(html).toContain('aria-label="Reading what waits"');
    expect(text(html)).not.toMatch(/Needs you \d/);
    expect(text(panelOf({ row: late, detail: undefined, failed: true }))).toContain('|What waits in it could not be read.|Try again|');
  });

  it('says in each part, on a phone too, that what it shows is from before', () => {
    for (const part of ['needs', 'pulls', 'about'] as const) {
      expect(text(panelOf({ row: busy, part, failed: true, page: true }))).toContain('|This is from before. It could not be read again.|Try again|');
      expect(text(panelOf({ row: busy, part, detail: undefined, failed: true, page: true })).match(/Try again/g)).toHaveLength(1);
    }
  });

  describe('its pull requests', () => {
    const agents = [agent('Checkout: gift cards'), agent('Checkout: texts', { model: null }), agent('Checkout: tests')];
    const cards = build(209, 'review', { title: 'Gift cards', holds: [hold('review', 'Theo')], task: 'NW-138', taskId: 'nw-138', agents });
    const tools = build(88, 'held', { title: 'Newer library', holds: [hold('checks', null, { since: ago(2) })], checks: 'failing' });
    const texts = build(58, 'ready', { title: 'New texts', checks: 'passing', reviews: [review('Dana', 'approved')] });
    const speed = build(0, 'running', { title: 'Shop: speed', pull: null, agents: [agent('Shop: speed', { running: true, ranAt: ago(1) })] });
    const odd = build(7, 'idle', { title: 'No page' });
    const [sums, taxes] = [build(205, 'landed', { title: 'Sums', reviews: [review('Theo', 'approved', { at: ago(70) })] }), build(203, 'landed', { title: 'Taxes' })];
    const open = [texts, cards, speed, tools, { ...odd, pull: { ...odd.pull!, url: 'javascript:alert(1)' } }];
    const t3 = { status: 'connected', openIn: { here: 'studio', app: true, machines: { studio: { linked: false, pages: [] } } }, machines: [] } as unknown as T3Health;
    const show = (more: Partial<FoundWorkstreamDetail>, props: Partial<ComponentProps<typeof WorkPanel>> = {}) => renderToStaticMarkup(
      <T3State.Provider value={t3}><WorkPanel row={busy} detail={detailOf(busy, more)} failed={false} onRetry={nothing} nowMs={NOW} part="pulls" onPart={nothing} {...props} /></T3State.Provider>);

    it('stand in the order of who has to do something, with who reviews it, the task it is for and the thread that builds it', () => {
      const html = show({ builds: open });
      expect([...html.matchAll(/data-turn="(\w+)"/g)].map(([, turn]) => turn)).toEqual(['stuck', 'others', 'running', 'ready', 'idle']);
      expect(text(html)).toContain("|Newer library|#88|Tests failing since 10:00|Th|Gift cards|#209|Waiting on Theo's review since Monday.|For NW-138|Checkout: gift cards|, Opus 5.6|Checkout: texts|Shop: speed|T3|At work since 11:00|Opus 5.6 on Studio Mac|");
      expect(text(html)).toContain('|New texts|#58|Ready to merge, last moved on Monday.|Approved by Dana on Monday, tests pass|No page|#7|Nobody on it since Monday|');
      // Three pages of pull requests, two threads of one of them, and the thread without one. An address that runs something opens nothing
      const leads = (of: string) => [...of.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([, to]) => (to.includes('/pull/') ? 'pull' : to.includes('/threads/') ? 'thread' : to));
      expect(leads(html)).toEqual(['pull', 'pull', 'thread', 'thread', 'thread', 'pull']);
      expect(html).toContain('title="Open it in T3. Opus 5.6 on Studio Mac, last at work on Monday"');
      expect(leads(panelOf({ row: busy, detail: detailOf(busy, { builds: open }), part: 'pulls' }))).toEqual(['pull', 'pull', 'pull']);
    });

    it('name their repository only where the numbers of two stand beside each other, and its owner where two are called alike', () => {
      const of = (...repositories: string[]) => text(show({ builds: [cards, ...repositories.map((name, at) => build(12 + at, 'idle', { title: `Sums ${at}` }, name))] }));
      expect(of()).toContain('|Gift cards|#209|');
      expect(of('northwind/shop-api')).toMatch(/\|Gift cards\|shop-web\|#209\|.*\|Sums 0\|shop-api\|#12\|/);
      expect(of('northwind/shop-api', 'lumen/shop-web')).toMatch(/\|Gift cards\|northwind\/shop-web\|#209\|.*\|Sums 0\|shop-api\|#12\|.*\|Sums 1\|lumen\/shop-web\|#13\|/);
    });

    it('have the merged ones behind the open ones, and a way to those of before', () => {
      const html = text(show({ builds: [sums, taxes, cards], stages: { ...NO_BUILDS, review: 1, landed: 2 }, older: { landed: 14, before: ago(720) } }));
      expect(html).toMatch(/Gift cards.*\|Merged in the last 30 days\|2\|Sums\|#205\|Merged on Monday\.\|Approved by Theo on Monday\|Taxes\|#203\|Merged on Monday\|Show 14 merged earlier\|/);
      expect(text(show({ builds: [sums] }))).toContain('|No pull request is open.|Merged in the last 30 days|1|Sums|');
      expect(text(show({ builds: [cards] }))).not.toMatch(/Merged|earlier/);
    });

    it('stand under the parts of the workstream, one folded where nothing in it is open', () => {
      const progress = { all: 9, done: 5, review: 1, moving: 0 };
      const of = { ...busy, progress };
      const html = show({ builds: [{ ...cards, module: 'pay' }, { ...sums, module: 'mail' }, tools], modules: [module('mail', 4, 4), module('pay', 5, 1)], progress }, { row: of });
      expect([...html.matchAll(/data-work-module="([\w-]+)"( data-work-open="")?/g)].map(([, id, unfolded]) => [id, Boolean(unfolded)])).toEqual([['pay', true], ['no-task', true]]);
      expect(text(html)).toMatch(/\|pay\|1 of 5\|done\|Th\|Gift cards\|.*\|1 finished module\|No task named\|1 open\|Newer library\|/);
      expect(text(html)).not.toContain('|Sums|');
    });

    it('shows open tasks without pulls and skips the level that contains them all', () => {
      const only = task('NW-138', 'Print the card', { module: 'pay', stateName: 'Started', assigneeName: 'Theo', dueDate: '2026-12-24' });
      const row = { ...busy, counts: { tasks: 1, threads: 0, pullRequests: 0 } };
      const html = show({ tasks: [only], modules: [module('pay', 1, 0)] }, { row });
      expect(text(html)).toContain('|Print the card|Started · Theo · Due today|');
      expect(text(html)).not.toContain('|pay|');
      expect(text(show({ tasks: [only], modules: [module('pay', 1, 0), module('shop', 1, 0)] }, { row }))).toContain('|Modules|');
    });

    it('marks guesses for a task and a module and nests the thread with the open task', () => {
      const html = show({ tasks: [task('NW-138', 'Print the card', { module: 'pay' })], modules: [module('pay', 2, 0), module('shop', 1, 0)],
        builds: [{ ...cards, module: 'pay', taskBy: 'plan' }, { ...tools, module: 'shop', taskBy: 'plan' }] });
      expect(html).toMatch(/data-task-group="nw-138".*Print the card.*Probably for NW-138.*Checkout: gift cards/);
      expect(text(html)).toContain('Probably for shop');
    });

    it('have as many bones as there will be lines, up to a screen of them', () => {
      const bones = (of: Partial<FoundWorkstream>) => panelOf({ row: { ...busy, ...of }, detail: undefined, part: 'pulls' }).match(/data-skeleton-bone/g);
      expect(bones({})).toHaveLength(12);
      expect(bones({ counts: { ...busy.counts, pullRequests: 0 }, stages: { ...NO_BUILDS, running: 1, landed: 2 } })).toHaveLength(6);
      expect(bones({ stages: { ...NO_BUILDS, landed: 30 } })).toHaveLength(16);
      expect(text(panelOf({ row: busy, detail: undefined, failed: true, part: 'pulls' }))).toContain('|The pull requests could not be read.|Try again|');
    });
  });

  it('says how far it is, or why nobody can', () => {
    const progress = { all: 22, done: 14, review: 3, moving: 0 };
    const about = (of: Partial<FoundWorkstream>) => panelOf({ row: { ...busy, ...of }, part: 'about' });
    expect(text(about({ progress }))).toContain('|14 of 22 done, 3 in review|');
    expect(about({ progress })).toMatch(/data-work-bar="14\/22".*data-part="done".*data-part="review"/);
    expect(about({ progress })).not.toContain('data-part="moving"');
    expect(text(about({}))).toContain('|2 tasks are open. Not every task of it is known, so nobody can say how far it is.|');
    // One that has a tracker without a task in it yet
    expect(about({ progress: { all: 0, done: 0, review: 0, moving: 0 }, counts: { threads: 1, tasks: 0, pullRequests: 0 } })).not.toMatch(/data-work-bar|data-work-no-bar/);
  });

  it('has the tasks under About where no row unfolds them: on a phone, and once all are done', () => {
    const done = detailOf(busy, { tasks: [task('NW-3', 'Old one', { stateGroup: 'completed' })] });
    const at = (tasks: number, page: boolean) => text(panelOf({ row: { ...busy, counts: { ...busy.counts, tasks } }, detail: done, part: 'about', page }));
    expect(at(1, false)).not.toContain('1 done');
    expect(at(0, false)).toContain('|No task is open.|1 done|');
    expect(at(1, true)).toContain('|1 done|');
  });

  it('shows no place where there is none, and says the last move once', () => {
    const html = text(panelOf({ row: some.workstreams[4] }));
    expect(html).not.toContain('Where it lives');
    expect(html).not.toContain('Add a repository');
    expect(html.match(/Last moved/g)).toHaveLength(1);
  });

  it('shows the first few places of each kind, all on demand, and never claims a whole project for a part of it', () => {
    const many = Array.from({ length: 15 }, (_, at) => place(`l${at}`, `Project ${at}`, { kind: 'linear', part: { by: 'start', text: 'Shop' }, shared: true }));
    const html = panelOf({ row: { ...shop, places: [...many, place('r', 'northwind/shop-web')] }, part: 'about' });
    expect(html.match(/data-work-place=/g)).toHaveLength(4);
    expect(html.indexOf('northwind/shop-web')).toBeLessThan(html.indexOf('Project 0'));
    expect(text(html)).toContain('|Show all 16|');
    expect(text(html)).toContain('|Project 0|Tasks that start with “Shop:”|');
  });

  it('has a menu for each place, and one to add another also where there is none', () => {
    const html = panelOf({ row: shop, part: 'about', onPlaceMenu: nothing, heldPlace: 'shop-place', drags: true });
    expect(html).toMatch(/data-work-place-line="shop-place" data-work-held="" draggable="true"/);
    expect(html).toContain('aria-label="Change northwind/shop"');
    expect(text(html)).toContain('|Add a repository or project|');
    expect(text(panelOf({ row: some.workstreams[4], onPlaceMenu: nothing }))).toContain('|Add a repository or project|');
  });

  it('opens no link that is not one to a web page', () => {
    const html = panelOf({ row: { ...shop, next: { text: 'Go', url: 'javascript:alert(1)' }, places: [place('r', 'x', { url: 'file:///etc' })] }, part: 'about' });
    expect(text(html)).toContain('|Go|');
    expect(html).not.toMatch(/href="(javascript|file)/);
  });
});

describe('what an agent finished', () => {
  const flow = piece('flow', 'The booking flow', { thread: 'Calendar', at: ago(5), look: 'Open it on a phone.', url: 'https://github.com/northwind/shop-web/pull/209' });
  const booked = row('booked', 'north', { name: 'Booking', standing: 'done', status: 'It is ready.', next: { text: 'Ship it', url: null }, finished: [flow] });
  const read = detailOf(booked, { finished: [{ ...flow, report: 'The flow has **three** steps.' }] });

  it('stands in the row with how to look at it, right after what needs the person, and has a tab with its number', () => {
    const html = page(answer(groups, [row('gifts', 'north'), booked, shop]));
    expect(rowOf(html, 'booked')).toContain('|Booking|Done|The booking flow|Ready for you|:|Open it on a phone.|');
    expect(html).toMatch(/<time[^>]*title="Done [^"]*">5h<\/time>/);
    expect([...html.matchAll(/data-work-row="(\w+)"/g)].map(([, id]) => id)).toEqual(['shop', 'booked', 'gifts']);
    const tabs = [...html.matchAll(/<button[^>]*data-tab="[^>]*>/g)].map(([tab]) => [/data-tab="(\w+)"/.exec(tab)![1], /data-done="(\d+)"/.exec(tab)?.[1] ?? null]);
    expect(tabs).toEqual([['all', null], ['needs_you', null], ['done', '1'], ['moving', null], ['waiting', null]]);
    // Nothing is bright green while nothing is done
    expect(page(some)).not.toContain('data-done=');
    // A day to come has the place where the row says how to look at it, so that stands under what is done
    const later = rowOf(page(answer(groups, [{ ...booked, nextNeeded: need('Pick a price', { day: '2026-12-29' }) }])), 'booked');
    expect(later).toContain('|Booking|Done|The booking flow|Next|Open it on a phone.|Needs you Tue 29 Dec|:|Pick a price|');
  });

  it('begins the panel with what it is, how to look at it and what the agent wrote, over the two ways on', () => {
    const html = panelOf({ row: booked, detail: read, asks: fromApp([]) });
    expect(text(html)).toContain('|The booking flow|Done 5 hours ago in “Calendar”|Open it on a phone.|Open pull request #209|');
    expect(text(html)).toContain('|What the agent wrote|The flow has|three|steps.|');
    expect(text(html)).toContain('|Looks good|Takes it off the list. Nothing is sent.|');
    expect(html).toContain('aria-label="Say what to change"');
    expect(html).toContain('href="https://github.com/northwind/shop-web/pull/209"');
    // Until it is read, what the row knows is there
    expect(text(panelOf({ row: booked, detail: undefined, asks: fromApp([]) }))).toContain('|The booking flow|');
  });

  it('names the other finished pieces under the newest one', () => {
    const list = piece('list', 'The price list', { at: ago(30) });
    expect(text(panelOf({ row: { ...booked, finished: [flow, list] }, detail: undefined }))).toMatch(/\|The booking flow\|.*\|Also done\|The price list\|1d\|/);
  });

  it('is still said under About once it is over', () => {
    const over = [flow, ...['a', 'b', 'c', 'd'].map((id) => piece(id, `Piece ${id}`, { at: ago(50), url: null }))];
    const about = text(panelOf({ row: { ...booked, standing: 'quiet', finished: [] }, detail: detailOf(booked, { finishedBefore: over }), part: 'about' }));
    expect(about).toContain('|Finished before|5|The booking flow|5 hours ago|Piece a|');
    expect(about).toContain('|Show all 5|');
  });
});

it('gives no state of a task the green of finished work, in the colours of either tracker', () => {
  const green = ['#0f783c', '#4cb782', '#22c55e', '#16A34A', '#46A758', '#84cc16'];
  const other = ['#5e6ad2', '#f2c94c', '#f59e0b', '#26b5ce', '#95a2b3', '#eb5757', '#60646C', '#3b82f6', '#bec2c8', 'var(--ok)', ''];
  expect([green.filter((one) => !isGreen(one)), other.filter(isGreen)]).toEqual([[], []]);
});

describe('the tasks of an open row', () => {
  const items = (props: Partial<ComponentProps<typeof WorkItems>>) =>
    renderToStaticMarkup(<WorkItems inside={undefined} counts={{ threads: 1, tasks: 9, pullRequests: 0 }} failed={false} onRetry={nothing} nowMs={NOW} {...props} />);
  const cards = pull(209, 'Gift cards', [waitsOn('Theo'), pill('review_by_you')]);
  const tasks = [
    task('NW-1', 'Gift cards', { stateGroup: 'started', stateName: 'In review', assigneeName: 'Priya Raman', pullRequests: [cards] }),
    task('NW-2', 'Return policy', { mine: true, dueDate: '2026-12-22' }),
    task('NW-3', 'Old one', { stateGroup: 'completed', stateName: 'Done' }),
  ];

  it('shows a task with its state and whose it is, and leaves the pull requests to the panel', () => {
    const html = text(items({ inside: { tasks, pullRequests: [cards, pull(88, 'Newer library')] } }));
    expect(html).toContain('|NW-1|Gift cards|In review|PR|Priya Raman|NW-2|Return policy|Late since Tuesday|You|1 done|');
    expect(html).not.toMatch(/#209|#88|NW-3/);
    expect(text(items({ inside: { tasks, pullRequests: [] }, titled: true }))).toContain('|Tasks|2|NW-1|');
  });

  it('shows the first few of many, as many bones as lines, and says when it could not be read', () => {
    const many = Array.from({ length: 700 }, (_, at) => task(`NW-${at}`, `Task ${at}`));
    const html = items({ inside: { tasks: many, pullRequests: [] } });
    expect(html.match(/data-work-task=/g)).toHaveLength(6);
    expect(text(html)).toContain('|Show all 700|');
    expect(items({}).match(/data-skeleton-bone/g)).toHaveLength(18);
    expect(text(items({ failed: true }))).toContain('|The tasks could not be read.|Try again|');
  });
});

it('shows what belongs to no workstream in steps, in the order of the server, with a search', () => {
  const of = group('north', 'Northwind', { loose: { tasks: 120, pullRequests: 125 } });
  const detail = {
    ...of, waits: [{ on: 'you', kind: 'review' as const, text: 'Build tools', ref: '#7', since: null, url: null, about: null }],
    tasks: Array.from({ length: 120 }, (_, at) => task(`NW-${at}`, `Task ${at}`)), pullRequests: Array.from({ length: 125 }, (_, at) => pull(at + 1, `Change ${at}`)),
  };
  const panel = (more: Partial<ComponentProps<typeof GroupPanel>>) =>
    renderToStaticMarkup(<GroupPanel group={of} detail={detail} failed={false} onRetry={nothing} nowMs={NOW} onPart={nothing} part="about" {...more} />);
  const html = panel({});
  expect(html.match(/data-loose-task=/g)).toHaveLength(40);
  expect(html.indexOf('Task 0<')).toBeLessThan(html.indexOf('Task 1<'));
  expect(text(html)).toContain('|Show 80 more|');
  expect(text(html)).toMatch(/Tasks 120.*Pull requests 125/);
  expect(html).toContain('Search what belongs to no workstream in Northwind');

  // What the page's search found goes on here, on the tab that has it
  const sought = text(panel({ sought: { words: 'change 124' } }));
  expect(sought).toMatch(/\|Tasks 0\|.*\|Pull requests 2\|/);
  expect(sought).toContain('|Found|2|Change 123|');
});

it('begins the panel of a group with what needs the person in any of its workstreams, each with the name of its own', () => {
  const of = group('north', 'Northwind', { loose: { tasks: 1, pullRequests: 0 } });
  const detail = { ...of, waits: [{ on: 'you', kind: 'review' as const, text: 'Build tools', ref: '#7', since: null, url: null, about: null }], tasks: [task('NW-1', 'Renew the certificate')], pullRequests: [] };
  const cards = [question('a', 'Which day?'), question('b', 'Which grind?'), question('c', 'Who pays?')];
  const names: Record<string, string> = { a: 'Online shop', b: 'Subscriptions' };
  const panel = (more: Partial<ComponentProps<typeof GroupPanel>>) =>
    text(renderToStaticMarkup(<GroupPanel group={of} detail={detail} failed={false} onRetry={nothing} nowMs={NOW} onPart={nothing} {...more} />));
  const all = panel({ cards, asks: fromApp(cards), nameOf: ({ id }) => names[id] ?? null });
  expect(all).toContain('|Needs you 4|');
  expect(all).toContain('|Which day?|Online shop|since 11:00|Which grind?|Subscriptions|since 11:00|Who pays?|since 11:00|Build tools|#7|Your review|');
  expect(all).not.toContain('Renew the certificate');
  // Without a question the review stands alone, and without anything the panel says what the group is about
  expect(panel({})).toMatch(/\|Needs you 1\|.*\|About\|Build tools\|#7\|/);
  expect(panel({ detail: { ...detail, waits: [] } })).toContain('|Without a workstream|These belong to Northwind and to none of its workstreams.|');
});

it('begins the panel of a group with what needs the person before it has read which task that is', () => {
  const of = group('north', 'Northwind', { nextNeeded: need('Renew the certificate', { day: '2026-12-29', about: 'task:nw-1' }) });
  const html = renderToStaticMarkup(<GroupPanel group={of} detail={undefined} failed={false} onRetry={nothing} nowMs={NOW} onPart={nothing} />);
  expect([/data-work-part="(\w+)"/.exec(html)?.[1], html.includes('Reading what waits')]).toEqual(['needs', true]);
});
